import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestHarness, parseToolResult } from '@chrischall/mcp-utils/test';
import type { InkClient } from '../src/client.js';
import { registerCardSearchTools } from '../src/tools/catalog.js';

// A recorded Ink reply, scrubbed (see scripts/mkfixtures.mjs).
const ROUTES: Record<string, unknown> = {
  '/product/list': JSON.parse(readFileSync(join(__dirname, 'fixtures', 'product_list.json'), 'utf8')),
};

const clientFor = (routes: Record<string, unknown>) =>
  ({ post: vi.fn(async (path: string) => routes[path]) }) as unknown as InkClient;

async function callWith(routes: Record<string, unknown>, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const h = await createTestHarness((s) => registerCardSearchTools(s, clientFor(routes)));
  const res = parseToolResult(await h.callTool(tool, args));
  await h.close();
  return res;
}
const call = (tool: string, args: Record<string, unknown> = {}) => callWith(ROUTES, tool, args);

async function expectToolError(tool: string, args: Record<string, unknown>, re: RegExp): Promise<void> {
  const h = await createTestHarness((s) => registerCardSearchTools(s, clientFor(ROUTES)));
  const out = (await h.callTool(tool, args)) as { isError?: boolean; content: Array<{ text: string }> };
  await h.close();
  expect(out.isError).toBe(true);
  expect(out.content.map((c) => c.text).join('\n')).toMatch(re);
}

describe('ink_search_cards / ink_get_card', () => {
  it('lists a category\'s cards with title, price and photo count', async () => {
    const r = (await call('ink_search_cards', { category_id: 3 })) as Record<string, any>;
    expect(r.category_id).toBe(3);
    expect(r.count).toBe(r.cards.length);
    expect(r.cards[0]).toMatchObject({ id: expect.anything(), name: expect.any(String) });
    expect(r.cards[0]).toHaveProperty('photos');
  });

  it('filters by a title query', async () => {
    const all = (await call('ink_search_cards', { category_id: 3 })) as Record<string, any>;
    const needle = String(all.cards[0].name).slice(0, 3).toLowerCase();
    const filtered = (await call('ink_search_cards', { category_id: 3, query: needle })) as Record<string, any>;
    expect(filtered.cards.every((c: any) => String(c.name).toLowerCase().includes(needle))).toBe(true);
  });

  it('returns suggestions when given a query but no category', async () => {
    const routes = { ...ROUTES, '/search/suggest': { suggestions: [{ phrase: 'birthday', category_id: '3' }] } };
    const h = await createTestHarness((s) => registerCardSearchTools(s, clientFor(routes)));
    const r = parseToolResult(await h.callTool('ink_search_cards', { query: 'birthday' })) as Record<string, any>;
    expect(r.suggestions[0]).toMatchObject({ phrase: 'birthday', category_id: '3' });
    await h.close();
  });

  it('errors when given neither category_id nor query', async () => {
    await expectToolError('ink_search_cards', {}, /category_id or a query/);
  });

  it('gets one card by category_id + product_id and errors on an unknown id', async () => {
    const list = (await call('ink_search_cards', { category_id: 3 })) as Record<string, any>;
    const pid = String(list.cards[0].id);
    const one = (await call('ink_get_card', { category_id: 3, product_id: pid })) as Record<string, any>;
    expect(String(one.id)).toBe(pid);
    await expectToolError('ink_get_card', { category_id: 3, product_id: 'zzz' }, /no card/);
  });

  it('each tool returns the raw payload for view: full', async () => {
    const cardsFull = (await call('ink_search_cards', { category_id: 3, view: 'full' })) as Record<string, any>;
    expect(cardsFull).toHaveProperty('products');
    const pid = String(cardsFull.products[0].id);
    expect(await call('ink_get_card', { category_id: 3, product_id: pid, view: 'full' })).toHaveProperty('id');
  });

  it('copes with an empty product list', async () => {
    expect((await callWith({ '/product/list': {} }, 'ink_search_cards', { category_id: 9 })) as any).toMatchObject(
      { count: 0 },
    );
    const h = await createTestHarness((s) => registerCardSearchTools(s, clientFor({ '/product/list': {} })));
    expect(((await h.callTool('ink_get_card', { category_id: 1, product_id: '1' })) as any).isError).toBe(true);
    await h.close();
  });

  it('cardCompact reads a portrait flag and a missing price', async () => {
    const routes = { '/product/list': { products: [{ id: 'p1', name: 'Tall', portrait: '1' }] } };
    const r = (await callWith(routes, 'ink_search_cards', { category_id: 1 })) as Record<string, any>;
    expect(r.cards[0]).toMatchObject({ orientation: 'portrait' });
    expect(r.cards[0].price).toBeUndefined();
  });

  it('search suggestions tolerate a missing suggestions array', async () => {
    const r = (await callWith({ '/search/suggest': {} }, 'ink_search_cards', { query: 'x' })) as Record<string, any>;
    expect(r.suggestions).toEqual([]);
  });

  it('cardCompact uses filters.orientation, counts colour options, filters a null name', async () => {
    const routes = {
      '/product/list': {
        products: [
          { id: 'a', name: null, filters: { orientation: 'landscape', number_of_photos: 2, color_option_map: [1, 2] }, is_new: true },
          { id: 'b', name: 'Bright' },
        ],
      },
    };
    const all = (await callWith(routes, 'ink_search_cards', { category_id: 1 })) as Record<string, any>;
    expect(all.cards[0]).toMatchObject({ orientation: 'landscape', color_options: 2, is_new: true });
    // a null-named product survives String(name ?? '') and is excluded by a text query
    const filtered = (await callWith(routes, 'ink_search_cards', { category_id: 1, query: 'bright' })) as Record<string, any>;
    expect(filtered.cards.map((c: any) => c.id)).toEqual(['b']);
  });
});
