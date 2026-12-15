// Every id argument takes a number or text, and both mean the same thing.
import { describe, expect, it, vi } from 'vitest';
import { confirmPreview, createTestHarness, parseToolResult, textOf } from '@chrischall/mcp-utils/test';
import type { InkClient } from '../src/client.js';
import { registerAccountTools } from '../src/tools/account.js';
import { registerCardTools } from '../src/tools/cards.js';
import { registerCartTools } from '../src/tools/cart.js';
import { registerCardSearchTools, registerCatalogTools } from '../src/tools/catalog.js';
import { registerContactTools } from '../src/tools/contacts.js';
import { registerDeliveryTools } from '../src/tools/delivery.js';
import { registerSignatureTools } from '../src/tools/signatures.js';

const ADA = {
  id: 42, name: 'Ada', street1: '1 Main St', city: 'Town', postalcode: '28200', verification_status: 'verified',
  groups: [{ id: 900, name: 'Family' }],
  events: [{ id: 700, event_type_id: 1, name: 'Birthday', month: 3, day: 14 }],
};
const READS: Record<string, unknown> = {
  '/addressbook/read': { recipients: [ADA] },
  '/event_type/list': { event_types: [{ id: 1, name: 'Birthday', is_date_editable: true }] },
  '/group_type/list': { group_types: [{ id: 1, name: 'Friends' }] },
  '/order/list': { orders: [{ order_id: 21 }] },
  '/product/list': { products: [{ id: 8, name: 'Card' }] },
  '/address/dpv': { address: { verification_status: 'dpv' } },
  '/billing/cart/info': { recipients: [{ contact_id: 42 }], price: { subtotal: 400, tax: 0, shipping: 0, total: 400 } },
  '/api/v1/sentiment/list': { data: [{ category_id: 3, category_name: 'Birthday', sentiment_messages: [{ messages: [{ message_text: 'Hi' }] }] }] },
};

async function open() {
  let cart = [{ item_id: 9, title: 'Card', template_name: 'ink_classic', subproduct_id: 8, price: 400 }];
  let signatures = [{ signature_id: 5 }];
  const sent: Array<[string, unknown]> = [];
  const client = {
    get: vi.fn(async (path: string) => (path === '/cart' ? { items: cart } : READS[path])),
    post: vi.fn(async (path: string, body?: unknown) => {
      sent.push([path, body]);
      if (path === '/api/v1/signature/list') return { signatures };
      if (path === '/api/v1/signature/delete') signatures = [];
      return READS[path] ?? {};
    }),
    delete: vi.fn(async (path: string, query: unknown) => {
      sent.push([path, query]);
      cart = [];
    }),
  } as unknown as InkClient;
  const h = await createTestHarness((s) => {
    for (const register of [registerAccountTools, registerCardTools, registerCartTools, registerCatalogTools, registerCardSearchTools, registerContactTools, registerDeliveryTools, registerSignatureTools]) {
      register(s, client);
    }
  });
  return { h, sent };
}

const idText = (args: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, /_id$/.test(k) ? String(v) : v]));

describe('id arguments', () => {
  it('are a plain text-or-number choice in every tool schema', async () => {
    const { h } = await open();
    const { tools } = await h.client.listTools();
    await h.close();
    const found: string[] = [];
    const walk = (tool: string, node: any): void => {
      for (const [name, prop] of Object.entries<any>(node?.properties ?? {})) {
        if (/_ids?$/.test(name)) {
          found.push(name);
          const { anyOf, description } = name.endsWith('s') ? { ...prop.items, description: prop.description } : prop;
          expect([tool, name, anyOf]).toEqual([tool, name, [{ type: 'string', minLength: 1 }, { type: 'number' }]]);
          expect(description).toBeTruthy();
        }
        walk(tool, prop);
      }
    };
    for (const t of tools) walk(t.name, t.inputSchema);
    expect([...new Set(found)].sort()).toEqual([
      'category_id', 'contact_id', 'contact_ids', 'item_id', 'occasion_id', 'order_id', 'product_id', 'relationship_id', 'signature_id',
    ]);
  });

  it.each([
    ['ink_upsert_contact', { contact_id: 42, city: 'Durham', relationship_id: 7 }],
    ['ink_delete_contact', { contact_id: 42 }],
    ['ink_upsert_occasion', { contact_id: 42, occasion_id: 700, day: 9 }],
    ['ink_delete_occasion', { contact_id: 42, occasion_id: 700 }],
    ['ink_add_contact_to_group', { contact_id: 42, group: 'Friends' }],
    ['ink_remove_contact_from_group', { contact_id: 42, group: 'Family' }],
    ['ink_remove_from_cart', { item_id: 9 }],
    ['ink_delete_signature', { signature_id: 5 }],
  ])('%s sends the same request for both, and one confirmation covers both', async (tool, asNumber) => {
    const requests = [];
    for (const [first, second] of [[idText(asNumber), idText(asNumber)], [asNumber, idText(asNumber)], [idText(asNumber), asNumber]]) {
      const { h, sent } = await open();
      const { confirmToken } = await confirmPreview(h, tool, first);
      const done = (await h.callTool(tool, { ...second, confirmToken })) as { isError?: boolean };
      expect(done.isError, textOf(done as never)).toBeFalsy();
      expect(textOf(done as never)).not.toContain('confirmation-required');
      requests.push(sent.filter(([path]) => /create|update|delete|cart/.test(path)));
      await h.close();
    }
    expect(requests[0]).toHaveLength(1);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[2]).toEqual(requests[0]);
  });

  it('sends a contact id as text and a relationship id as a number', async () => {
    const { h, sent } = await open();
    const args = { contact_id: 42, relationship_id: '7' };
    const { confirmToken } = await confirmPreview(h, 'ink_upsert_contact', args);
    await h.callTool('ink_upsert_contact', { ...args, confirmToken });
    await h.close();
    expect(sent.at(-1)).toEqual(['/addressbook/update', expect.objectContaining({ id: '42', relationship_id: 7 })]);
  });

  it.each([
    ['ink_get_contact', { contact_id: 42 }, { name: 'Ada' }],
    ['ink_get_order', { order_id: 21 }, { order_id: 21 }],
    ['ink_get_card', { category_id: 3, product_id: 8 }, { name: 'Card' }],
    ['ink_search_cards', { category_id: 3 }, { count: 1 }],
    ['ink_verify_address', { contact_id: 42 }, { contact: 'Ada' }],
  ])('%s finds the same thing for both', async (tool, args, expected) => {
    const { h } = await open();
    for (const a of [args, idText(args)]) expect(parseToolResult((await h.callTool(tool, a)) as never)).toMatchObject(expected);
    await h.close();
  });

  it('also work as numbers where a name is accepted too', async () => {
    const { h } = await open();
    expect(parseToolResult((await h.callTool('ink_list_message_ideas', { category: 3 })) as never)).toMatchObject({ name: 'Birthday' });
    expect(JSON.stringify(await confirmPreview(h, 'ink_upsert_occasion', { contact_id: 42, occasion: 1, month: 5, day: 6 }))).toContain('Birthday');
    await h.close();
  });

  it('ink_quote_card treats 42 and "42" as the same contact', async () => {
    const { h, sent } = await open();
    for (const id of [42, '42']) {
      const quote = parseToolResult((await h.callTool('ink_quote_card', { contact_ids: [id] })) as never);
      expect(quote).toMatchObject({ recipients: [{ contact_id: '42', name: 'Ada' }] });
      expect(sent.at(-1)![1]).toMatchObject({ addressbook_ids: '[42]' });
    }
    expect(textOf((await h.callTool('ink_quote_card', { contact_ids: [42, '42'] })) as never)).toMatch(/more than once/);
    await h.close();
  });

  it.each([
    ['ink_get_contact', { contact_id: '' }],
    ['ink_upsert_contact', { contact_id: 42, relationship_id: 'Mother' }],
    ['ink_quote_card', { contact_ids: ['Ada'] }],
  ])('%s refuses %j', async (tool, args) => {
    const { h } = await open();
    expect(((await h.callTool(tool, args)) as { isError?: boolean }).isError).toBe(true);
    await h.close();
  });
});
