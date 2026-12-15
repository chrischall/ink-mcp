import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createTestHarness, parseToolResult } from '@chrischall/mcp-utils/test';
import { registerCatalogTools } from '../src/tools/catalog.js';
import type { InkClient } from '../src/client.js';

const run = async (payload: unknown, tool: string, args = {}) => {
  const client = { get: async () => payload, post: async () => payload } as unknown as InkClient;
  const h = await createTestHarness((s) => registerCatalogTools(s, client));
  const out = parseToolResult(await h.callTool(tool, args));
  await h.close();
  return out;
};

describe('ink_list_event_types date annotation', () => {
  beforeAll(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
  });
  afterAll(() => vi.useRealTimers());

  // Ink's event_type/list shape, with its stale 2027-everywhere dates.
  const payload = {
    success: true,
    event_types: [
      { id: '3', name: 'Easter', month: 3, day: 28, icon_url: 'https://cdn.x/e.png' },
      { id: '2', name: 'Christmas', month: 12, day: 25 },
      { id: '1', name: 'Birthday', month: 0, day: 0 },
    ],
  };

  it('computes the next date and checks the one from Ink against it in compact', async () => {
    const out = (await run(payload, 'ink_list_event_types')) as {
      event_types: Array<Record<string, unknown>>;
    };
    const [easter, christmas, birthday] = out.event_types;
    expect(easter).toMatchObject({
      name: 'Easter',
      month: 3,
      day: 28,
      next_date: '2027-03-28',
      date_source: 'computed',
      ink_date_suspect: false,
    });
    // media URL stripped by the compact sanitizer
    expect(easter.icon_url).toBeUndefined();
    expect(christmas).toMatchObject({ next_date: '2026-12-25', date_source: 'ink' });
    expect(christmas.ink_date_suspect).toBeUndefined();
    expect(birthday.next_date).toBeUndefined();
  });

  it('leaves the full view untouched', async () => {
    expect(await run(payload, 'ink_list_event_types', { view: 'full' })).toEqual(payload);
  });
});

describe('ink_list_countries slimming', () => {
  const payload = {
    success: true,
    countries: [
      {
        name: 'United States',
        code: 'US',
        timing: 'Once shipped, cards arrive in 3-9 days',
        states: [{ name: 'California', shortname: 'CA', cities: ['LA', 'SF'] }],
      },
      { name: 'Japan', code: 'JP', timing: 'International', states: [] },
    ],
    gift_countries: [],
  };

  it('returns a short list by default', async () => {
    expect(await run(payload, 'ink_list_countries')).toEqual({
      countries: [
        { name: 'United States', code: 'US', timing: 'Once shipped, cards arrive in 3-9 days', has_states: true },
        { name: 'Japan', code: 'JP', timing: 'International', has_states: false },
      ],
    });
  });

  it('returns one country\'s states when `country` is given (by code or name)', async () => {
    const expected = {
      country: { name: 'United States', code: 'US', timing: 'Once shipped, cards arrive in 3-9 days' },
      states: [{ name: 'California', shortname: 'CA', cities: ['LA', 'SF'] }],
    };
    expect(await run(payload, 'ink_list_countries', { country: 'us' })).toEqual(expected);
    expect(await run(payload, 'ink_list_countries', { country: 'United States' })).toEqual(expected);
  });

  it('reports an unknown country as null', async () => {
    expect(await run(payload, 'ink_list_countries', { country: 'ZZ' })).toEqual({ country: null, states: [] });
  });

  it('full view returns the whole payload', async () => {
    expect(await run(payload, 'ink_list_countries', { view: 'full' })).toEqual(payload);
  });
});
