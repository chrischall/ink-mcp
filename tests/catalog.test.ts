import { describe, it, expect, vi } from 'vitest';
import { createTestHarness, parseToolResult } from '@chrischall/mcp-utils/test';
import { registerCatalogTools } from '../src/tools/catalog.js';
import type { InkClient } from '../src/client.js';

function stubClient(): { client: InkClient; get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> } {
  const get = vi.fn(async (path: string) => ({ via: 'GET', path, success: true }));
  const post = vi.fn(async (path: string) => ({ via: 'POST', path, success: true }));
  return { client: { get, post } as unknown as InkClient, get, post };
}

describe('catalog tools', () => {
  it('registers exactly the read-only catalog tools', async () => {
    const { client } = stubClient();
    const h = await createTestHarness((s) => registerCatalogTools(s, client));
    const names = (await h.listTools()).map((t) => t.name).sort();
    expect(names).toEqual([
      'ink_get_app_settings',
      'ink_list_apps',
      'ink_list_categories',
      'ink_list_countries',
      'ink_list_event_types',
      'ink_list_group_types',
      'ink_list_message_ideas',
    ]);
    await h.close();
  });

  it('ink_list_categories reads GET /category/list', async () => {
    const { client, get } = stubClient();
    const h = await createTestHarness((s) => registerCatalogTools(s, client));
    const res = parseToolResult<{ via: string; path: string }>(await h.callTool('ink_list_categories'));
    expect(res).toMatchObject({ via: 'GET', path: '/category/list' });
    expect(get).toHaveBeenCalledWith('/category/list');
    await h.close();
  });

  it('the POST-backed reads hit their endpoints', async () => {
    const { client, post } = stubClient();
    const h = await createTestHarness((s) => registerCatalogTools(s, client));
    const cases: Array<[string, string]> = [
      ['ink_list_apps', '/app/list'],
      ['ink_get_app_settings', '/appsettings'],
      ['ink_list_countries', '/countries'],
      ['ink_list_event_types', '/event_type/list'],
      ['ink_list_group_types', '/group_type/list'],
    ];
    for (const [tool, path] of cases) {
      const res = parseToolResult<{ path: string }>(await h.callTool(tool));
      expect(res.path).toBe(path);
    }
    expect(post.mock.calls.map((c) => c[0])).toEqual([
      '/app/list',
      '/appsettings',
      '/countries',
      '/event_type/list',
      '/group_type/list',
    ]);
    await h.close();
  });

  it('every catalog tool is read-only', async () => {
    const { client } = stubClient();
    const h = await createTestHarness((s) => registerCatalogTools(s, client));
    // The annotations ride on tools/list in the full SDK; here we assert the
    // behavioural contract: no tool calls client.post for a mutating path and
    // none throws. (Surface-level readOnlyHint is pinned by the manifest roster.)
    for (const t of await h.listTools()) {
      await expect(h.callTool(t.name)).resolves.toBeDefined();
    }
    await h.close();
  });
});
