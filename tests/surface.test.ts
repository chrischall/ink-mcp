import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import {
  createTestHarness,
  expectMintHintContract,
  listRegisteredTools,
  mintHintReport,
  parseToolResult,
} from '@chrischall/mcp-utils/test';
import type { InkClient } from '../src/client.js';
import { registerAuthTools } from '../src/tools/auth.js';
import { registerCatalogTools } from '../src/tools/catalog.js';
import { registerAccountTools } from '../src/tools/account.js';
import { registerContactTools } from '../src/tools/contacts.js';
import { registerCardTools } from '../src/tools/cards.js';
import { registerCartTools } from '../src/tools/cart.js';
import { registerSignatureTools } from '../src/tools/signatures.js';
import { registerDeliveryTools } from '../src/tools/delivery.js';
import { registerHealthcheckTools } from '../src/tools/healthcheck.js';

const none = {} as InkClient;
const served = () =>
  listRegisteredTools(
    [registerHealthcheckTools, registerAuthTools, registerCatalogTools, registerAccountTools, registerContactTools, registerCardTools, registerCartTools, registerSignatureTools, registerDeliveryTools].map(
      (r) => (s) => r(s, none),
    ),
  );

describe('_meta.mint context-group hints', () => {
  it('every served tool but the healthcheck carries a valid family hint', async () => {
    const tools = await served();
    expect(tools).toHaveLength(34);
    expectMintHintContract(tools, { prefix: 'ink', domain: 'family' });
  });

  it('places each tool under its intent, and nothing is canonical', async () => {
    const { byIntent, canonical } = mintHintReport(await served(), { prefix: 'ink', domain: 'family' });
    expect(Object.fromEntries(Object.entries(byIntent).map(([k, v]) => [k, [...v].sort()]))).toEqual({
      lookup: [
        'ink_get_account',
        'ink_get_app_settings',
        'ink_get_card',
        'ink_get_cart',
        'ink_get_contact',
        'ink_get_order',
        'ink_list_address_book',
        'ink_list_apps',
        'ink_list_categories',
        'ink_list_countries',
        'ink_list_event_types',
        'ink_list_group_types',
        'ink_list_message_ideas',
        'ink_list_occasions',
        'ink_list_orders',
        'ink_list_signatures',
        'ink_preview_message',
        'ink_quote_card',
        'ink_search_cards',
        'ink_verify_address',
      ],
      change: [
        'ink_add_contact_to_group',
        'ink_delete_contact',
        'ink_delete_occasion',
        'ink_delete_signature',
        'ink_prepare_card',
        'ink_remove_contact_from_group',
        'ink_remove_from_cart',
        'ink_save_signature',
        'ink_upload_slots',
        'ink_upsert_contact',
        'ink_upsert_occasion',
      ],
      other: ['ink_begin', 'ink_login'],
    });
    // A card catalog answers no what's-new / what's-due / what's-on question.
    expect(canonical).toEqual([]);
  });
});

describe('the catalog view', () => {
  const payload = { success: true, rows: [{ id: 7, name: 'Birthday', img: 'https://cdn.example.com/a.jpg' }] };
  const client = { get: vi.fn(async () => payload), post: vi.fn(async () => payload) } as unknown as InkClient;

  it.each([
    'ink_list_categories',
    'ink_list_apps',
    'ink_get_app_settings',
    'ink_list_countries',
    'ink_list_event_types',
    'ink_list_group_types',
  ])('%s drops image URLs by default and returns everything for view: full', async (tool) => {
    const h = await createTestHarness((s) => registerCatalogTools(s, client));
    const compact = await h.callTool(tool);
    // compact strips the success envelope (bug #2) and media URLs (bug #1).
    expect(parseToolResult(compact)).toMatchObject({ rows: [{ id: 7, name: 'Birthday' }] });
    expect(JSON.stringify(parseToolResult(compact))).not.toContain('success');
    expect(JSON.stringify(compact)).not.toContain('cdn.example.com');
    // full is untouched for ordinary reads; app settings is never guaranteed
    // byte-identical (it is always redacted), so assert it still carries the URL.
    const full = parseToolResult(await h.callTool(tool, { view: 'full' }));
    if (tool === 'ink_get_app_settings') expect(JSON.stringify(full)).toContain('cdn.example.com');
    else expect(full).toEqual(payload);
    await h.close();
  });
});

// Shape captured live 2026-12-14, where the payload is ~740,000 characters:
// every filter repeats its whole product list.
describe('ink_list_categories in compact view', () => {
  // Freeze "today" so the subtitle past/ends computation is deterministic.
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
  });
  afterAll(() => vi.useRealTimers());

  const category = (over: object) => ({
    id: '3', title: 'Birthday', subtitle: '', thumb_url: 'https://cdn.example.com/t.png', hidden: 0,
    products: ['11', '12'], product_details: [{ id: 11 }],
    pill_option_map: [{ id: 1, title: 'Humor', products: Array(500).fill({ subproduct_id: 8017 }) }],
    ...over,
  });
  const list = async (payload: unknown, args = {}) => {
    const client = { get: async () => payload } as unknown as InkClient;
    const h = await createTestHarness((s) => registerCatalogTools(s, client));
    const out = parseToolResult(await h.callTool('ink_list_categories', args));
    await h.close();
    return out;
  };

  it('summarises each category and gift category instead of listing every product', async () => {
    const payload = {
      success: true,
      categories: [category({}), category({ id: '9', title: 'Holiday', subtitle: 'December 4-12', hidden: 1 })],
      inkgifts: { gifts: [{ categories: [{ id: 3, section_title: 'Candy', thumbnail_url: 'https://x/y.jpg' }] }, {}] },
    };
    expect(await list(payload)).toEqual({
      categories: [
        { id: '3', title: 'Birthday', product_count: 2, filters: ['Humor'] },
        {
          id: '9',
          title: 'Holiday',
          subtitle: 'December 4-12',
          ends: '2026-12-12',
          past: true,
          hidden: true,
          product_count: 2,
          filters: ['Humor'],
        },
      ],
      gift_categories: [{ id: 3, title: 'Candy' }],
    });
    expect(await list(payload, { view: 'full' })).toEqual(payload);
  });

  it('include_past:false drops a category whose window has closed', async () => {
    const payload = {
      success: true,
      categories: [
        category({ id: '9', title: 'Holiday', subtitle: 'December 4-12' }),
        category({ id: '3', title: 'Birthday', subtitle: '' }),
      ],
    };
    const out = (await list(payload, { include_past: false })) as { categories: Array<{ id: string }> };
    expect(out.categories.map((c) => c.id)).toEqual(['3']);
  });

  it('copes with a category or a payload that lacks the optional lists', async () => {
    expect(await list({ categories: [{ id: '1', title: 'New' }] })).toEqual({
      categories: [{ id: '1', title: 'New', product_count: 0, filters: [] }],
      gift_categories: [],
    });
    expect(await list(null)).toBeNull();
  });
});

// Field names captured live 2026-12-14; the values here are invented.
describe('ink_get_app_settings', () => {
  const settings = {
    success: true,
    search_enabled: '1',
    // Matches the `password` rule and is dropped — a false positive on a flag,
    // accepted because the rule errs toward dropping (noted in the PR).
    pca_refund_after_password: '1',
    calendar_reminder_config: '{"keywords":"birthday"}',
    legal_urls: '{"privacy_url":"https://example.com/privacy"}',
  };
  const sensitive = {
    api_protection_debug_secret: 'fake-debug-value',
    sdk_app_keys: '{"iOS":{"adjust":"fake-sdk-value"}}',
    facebook_ahsdk_keys: '{"client_facebook_ahsdk_id":"fake-fb-value"}',
    user_ids_that_can_refund_giftcards: '101,102',
    'some-future-token': 'fake-token-value',
  };
  const read = async (payload: unknown, args: object) => {
    const client = { post: async () => payload } as unknown as InkClient;
    const h = await createTestHarness((s) => registerCatalogTools(s, client));
    const out = parseToolResult(await h.callTool('ink_get_app_settings', { ...args }));
    await h.close();
    return out;
  };

  // Both views drop the secrets/keys/merchant-id/staff-ids and parse the
  // JSON-encoded string values into structured data (bug #1). Compact also
  // strips the success envelope (bug #2); full keeps it.
  const structured = {
    search_enabled: '1',
    calendar_reminder_config: { keywords: 'birthday' },
    legal_urls: { privacy_url: 'https://example.com/privacy' },
  };

  it('full view keeps the envelope but drops every sensitive field, parsing nested JSON', async () => {
    expect(await read({ ...settings, ...sensitive }, { view: 'full' })).toEqual({
      success: true,
      ...structured,
    });
  });

  it('compact view also strips the success envelope', async () => {
    expect(await read({ ...settings, ...sensitive }, {})).toEqual(structured);
  });

  it('drops a CDN URL nested inside a JSON-string value in compact', async () => {
    const out = await read(
      { success: true, deals_thumbnail_overlay_info: '{"img":"https://cdn.x/o.png","label":"Sale"}' },
      {},
    );
    expect(out).toEqual({ deals_thumbnail_overlay_info: { label: 'Sale' } });
  });

  it('copes with an empty payload', async () => {
    expect(await read(null, {})).toEqual({});
    expect(await read(null, { view: 'full' })).toEqual({});
  });
});

// mcp-host validates mint.yaml on its own, but not against this server's tools:
// a renamed tool or argument would only surface as a broken hosted sign-in.
describe('the mint.yaml sign-in flow matches the tools it names', () => {
  type Call = { tool: string; args: Record<string, { from: string }>; prompt?: Array<{ name: string }> };
  const mint = parse(readFileSync(join(import.meta.dirname, '..', 'mint.yaml'), 'utf8')) as {
    auth: { fields: Array<{ name: string }>; flow: { steps: Call[]; capture: Call & { into: string } } };
    env: Array<{ name: string }>;
  };
  const { steps, capture } = mint.auth.flow;

  it('names registered tools and passes exactly their required arguments', async () => {
    const tools = await served();
    for (const call of [...steps, capture]) {
      const tool = tools.find((t) => t.name === call.tool);
      expect(tool, call.tool).toBeDefined();
      const schema = tool!.inputSchema as { required?: string[] };
      expect(Object.keys(call.args).sort(), call.tool).toEqual([...(schema.required ?? [])].sort());
    }
  });

  it('asks for every value it uses, and never declares the password as a stored field', () => {
    const fields = mint.auth.fields.map((f) => f.name);
    const prompted = steps.flatMap((s) => s.prompt ?? []).map((p) => p.name);
    for (const call of [...steps, capture])
      for (const { from } of Object.values(call.args)) expect([...fields, ...prompted]).toContain(from);
    expect(fields).not.toContain('INK_PASSWORD');
    expect(mint.env.map((e) => e.name)).not.toContain('INK_PASSWORD');
    expect(capture.into).toBe('INK_PRINCIPAL');
  });
});

describe('ink_list_message_ideas', () => {
  const payload = {
    success: true,
    data: [
      { category_id: 68, category_name: 'Cinco de Mayo', sentiment_messages: [] },
      { category_id: 1 },
      {
        category_id: 3, category_name: 'Birthday',
        sentiment_messages: [
          { id: 1, sentiment_category: 'Funny ', messages: [{ id: 9, message_text: 'Example one' }, { id: 10, message_text: 'Example two' }] },
          { id: 2 },
        ],
      },
    ],
  };
  const ideas = async (args: object, data: unknown = payload) => {
    const client = { get: vi.fn(async () => data) } as unknown as InkClient;
    const h = await createTestHarness((s) => registerCatalogTools(s, client));
    const res = (await h.callTool('ink_list_message_ideas', { ...args })) as { isError?: boolean };
    await h.close();
    expect(client.get).toHaveBeenCalledWith('/api/v1/sentiment/list');
    return res.isError ? JSON.stringify(res) : parseToolResult(res as never);
  };

  it('lists the categories that have messages', async () => {
    expect(await ideas({})).toEqual({ categories: [{ id: 3, name: 'Birthday', themes: ['Funny'], message_count: 2 }] });
  });

  it('returns the messages of one category, by name or id', async () => {
    const expected = { id: 3, name: 'Birthday', themes: [{ theme: 'Funny', messages: ['Example one', 'Example two'] }] };
    expect(await ideas({ category: 'birthday' })).toEqual(expected);
    expect(await ideas({ category: '3' })).toEqual(expected);
  });

  it('says when a category has no messages, and returns everything for view: full', async () => {
    expect(await ideas({ category: 'Cinco de Mayo' })).toMatch(/no message ideas for \\"Cinco de Mayo/);
    expect(await ideas({ category: 'Birthday' }, null)).toMatch(/no message ideas/);
    expect(await ideas({ view: 'full' })).toEqual(payload);
  });
});
