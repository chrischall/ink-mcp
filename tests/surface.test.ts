import { describe, it, expect, vi } from 'vitest';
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
import { registerHealthcheckTools } from '../src/tools/healthcheck.js';

const none = {} as InkClient;
const served = () =>
  listRegisteredTools([registerHealthcheckTools, registerAuthTools, registerCatalogTools].map((r) => (s) => r(s, none)));

describe('_meta.mint context-group hints', () => {
  it('every served tool but the healthcheck carries a valid family hint', async () => {
    const tools = await served();
    expect(tools).toHaveLength(9);
    expectMintHintContract(tools, { prefix: 'ink', domain: 'family' });
  });

  it('places each tool under its intent, and nothing is canonical', async () => {
    const { byIntent, canonical } = mintHintReport(await served(), { prefix: 'ink', domain: 'family' });
    expect(Object.fromEntries(Object.entries(byIntent).map(([k, v]) => [k, [...v].sort()]))).toEqual({
      lookup: [
        'ink_get_app_settings',
        'ink_list_apps',
        'ink_list_categories',
        'ink_list_countries',
        'ink_list_event_types',
        'ink_list_group_types',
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
    expect(parseToolResult(compact)).toMatchObject({ success: true, rows: [{ id: 7, name: 'Birthday' }] });
    expect(JSON.stringify(compact)).not.toContain('cdn.example.com');
    expect(parseToolResult(await h.callTool(tool, { view: 'full' }))).toEqual(payload);
    await h.close();
  });
});

// Shape captured live 2026-12-14, where the payload is ~740,000 characters:
// every filter repeats its whole product list.
describe('ink_list_categories in compact view', () => {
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
        { id: '9', title: 'Holiday', subtitle: 'December 4-12', hidden: true, product_count: 2, filters: ['Humor'] },
      ],
      gift_categories: [{ id: 3, title: 'Candy' }],
    });
    expect(await list(payload, { view: 'full' })).toEqual(payload);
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

  it.each([{}, { view: 'full' }])('leaves out the keys, secrets and user IDs Ink sends (%o)', async (args) => {
    expect(await read({ ...settings, ...sensitive }, args)).toEqual(settings);
  });

  it('copes with an empty payload', async () => {
    expect(await read(null, {})).toEqual({});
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
