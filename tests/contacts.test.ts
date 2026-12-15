import { describe, it, expect, vi } from 'vitest';
import { callConfirmed, confirmPreview, createTestHarness, ELICIT_DECLINE, parseToolResult, textOf } from '@chrischall/mcp-utils/test';
import type { InkClient } from '../src/client.js';
import { registerContactTools } from '../src/tools/contacts.js';

// Request bodies below are exactly what the Ink Cards app sends (build 8214,
// captured 2026-12-15), and were accepted by the live API on a throwaway contact.
const ada = {
  id: '42', name: 'Ada Lovelace', city: 'Springfield', state: 'TX',
  groups: [{ id: '900', group_type_id: '2', name: 'Family' }],
  events: [
    { id: '700', event_type_id: '1', name: 'Birthday', month: 3, day: 14 },
    { id: '701', event_type_id: '2', name: 'Christmas', month: 12, day: 25 },
    { id: '702', event_type_id: '29', name: 'Anniversary', month: 6, day: 1 },
  ],
};
const bare = { id: '43' };
const READS: Record<string, unknown> = {
  '/addressbook/read': { recipients: [ada, bare] },
  '/event_type/list': {
    event_types: [
      { id: '1', name: 'Birthday', month: 0, day: 0, is_date_editable: true },
      { id: '2', name: 'Christmas', month: 12, day: 25, is_date_editable: false },
      { id: '29', name: 'Anniversary', month: 0, day: 0, is_date_editable: true },
    ],
  },
  '/group_type/list': { group_types: [{ id: '1', name: 'Friends' }, { id: '2', name: 'Family' }] },
};

function setup(reads: Record<string, unknown> = READS, elicit?: typeof ELICIT_DECLINE) {
  const post = vi.fn(async (path: string, body: object = {}) =>
    ['/addressbook/read', '/event_type/list', '/group_type/list'].includes(path) ? reads[path] : { success: true, ...body },
  );
  const writes = () => post.mock.calls.filter(([path]) => /create|update|delete/.test(path));
  const harness = createTestHarness((s) => registerContactTools(s, { get: vi.fn(), post } as unknown as InkClient), elicit);
  return { harness, writes };
}

async function confirmed(tool: string, args: Record<string, unknown>) {
  const { harness, writes } = setup();
  const h = await harness;
  const preview = JSON.stringify(await confirmPreview(h, tool, args));
  expect(writes()).toEqual([]);
  const result = parseToolResult(await callConfirmed(h, tool, args));
  await h.close();
  return { preview, result, writes: writes() };
}

async function refused(tool: string, args: Record<string, unknown>, re: RegExp, reads = READS) {
  const { harness, writes } = setup(reads);
  const h = await harness;
  const res = (await h.callTool(tool, args)) as { isError?: boolean };
  await h.close();
  expect(res.isError).toBe(true);
  expect(textOf(res as never)).toMatch(re);
  expect(writes()).toEqual([]);
}

describe('ink_delete_contact', () => {
  it('names the contact in the preview, then deletes by id', async () => {
    const r = await confirmed('ink_delete_contact', { contact_id: '42' });
    expect(r.preview).toContain('Ada Lovelace');
    expect(r.preview).toContain('Springfield');
    expect(r.writes).toEqual([['/addressbook/delete', { id: '42' }]]);
    expect(r.result).toEqual({ deleted: true, contact_id: '42' });
  });

  it('falls back to the id when the contact has no name', async () => {
    expect((await confirmed('ink_delete_contact', { contact_id: '43' })).preview).toContain('contact 43');
  });

  it('refuses a contact Ink marks as not deletable', async () => {
    await refused('ink_delete_contact', { contact_id: '42' }, /cannot be deleted/, {
      '/addressbook/read': { recipients: [{ ...ada, deletable: false }] },
    });
  });
});

describe('ink_upsert_occasion', () => {
  it('adds an occasion by name', async () => {
    const r = await confirmed('ink_upsert_occasion', { contact_id: '43', occasion: 'birthday', month: 5, day: 6 });
    expect(r.writes).toEqual([
      ['/addressbook/event/create', { addressbook_id: '43', event_type_id: '1', month: 5, day: 6 }],
    ]);
    expect(r.preview).toContain('Birthday');
  });

  it('uses the date Ink gives a fixed holiday', async () => {
    const r = await confirmed('ink_upsert_occasion', { contact_id: '43', occasion: '2' });
    expect(r.writes).toEqual([
      ['/addressbook/event/create', { addressbook_id: '43', event_type_id: '2', month: 12, day: 25 }],
    ]);
  });

  it('moves a saved occasion, keeping the part of the date left out', async () => {
    const r = await confirmed('ink_upsert_occasion', { contact_id: '42', occasion_id: '702', day: 9 });
    expect(r.writes).toEqual([
      ['/addressbook/event/update', { id: '702', addressbook_id: '42', event_type_id: '29', month: 6, day: 9 }],
    ]);
    const m = await confirmed('ink_upsert_occasion', { contact_id: '42', occasion_id: '702', month: 8 });
    expect(m.writes[0][1]).toMatchObject({ month: 8, day: 1 });
  });

  it.each([
    [{ contact_id: '43' }, /needs an occasion/],
    [{ contact_id: '43', occasion: 'Arbor Day' }, /no occasion type "Arbor Day".*Birthday/s],
    [{ contact_id: '43', occasion: 'Birthday' }, /needs a month and a day/],
    [{ contact_id: '43', occasion: 'Birthday', month: 5 }, /needs a month and a day/],
    [{ contact_id: '43', occasion: 'Christmas', month: 12, day: 24 }, /Christmas has a fixed date/],
    [{ contact_id: '42', occasion_id: '701', day: 24 }, /Christmas has a fixed date/],
    [{ contact_id: '42', occasion_id: '702' }, /nothing to change/],
    [{ contact_id: '42', occasion_id: '702', occasion: 'Birthday', day: 3 }, /cannot change what kind/],
    [{ contact_id: '42', occasion_id: '999', day: 3 }, /no occasion with id 999/],
    [{ contact_id: '43', occasion_id: '702', day: 3 }, /no occasion with id 702/],
    [{ contact_id: '42', occasion: 'Birthday', month: 13, day: 1 }, /month/],
  ])('refuses %j', async (args, re) => {
    await refused('ink_upsert_occasion', args, re);
  });

  it('copes with an empty occasion type list', async () => {
    await refused('ink_upsert_occasion', { contact_id: '43', occasion: 'Birthday' }, /no occasion type/, {
      ...READS,
      '/event_type/list': undefined,
    });
  });
});

describe('ink_delete_occasion', () => {
  it('deletes a saved occasion', async () => {
    const r = await confirmed('ink_delete_occasion', { contact_id: '42', occasion_id: '700' });
    expect(r.preview).toContain('Birthday');
    expect(r.writes).toEqual([['/addressbook/event/delete', { addressbook_id: '42', id: '700' }]]);
    expect(r.result).toEqual({ deleted: true, contact_id: '42', occasion_id: '700' });
  });

  it('refuses an occasion that is not on that contact', async () => {
    await refused('ink_delete_occasion', { contact_id: '43', occasion_id: '700' }, /no occasion with id 700/);
  });
});

describe('ink_add_contact_to_group / ink_remove_contact_from_group', () => {
  it('adds by group name', async () => {
    const r = await confirmed('ink_add_contact_to_group', { contact_id: '42', group: 'friends' });
    expect(r.preview).toContain('Friends');
    expect(r.writes).toEqual([['/addressbook/group/create', { addressbook_id: '42', group_type_id: '1' }]]);
  });

  // The app left `id` out once and Ink refused it: "we could not find that group".
  it('removes with the id of the membership, not of the group type', async () => {
    const r = await confirmed('ink_remove_contact_from_group', { contact_id: '42', group: 'Family' });
    expect(r.writes).toEqual([['/addressbook/group/delete', { addressbook_id: '42', id: '900' }]]);
    expect(r.result).toEqual({ removed: true, contact_id: '42', group: 'Family' });
  });

  it('refuses an unknown group, and one the contact is not in', async () => {
    await refused('ink_add_contact_to_group', { contact_id: '42', group: 'Rivals' }, /no group "Rivals".*Friends, Family/s);
    await refused('ink_add_contact_to_group', { contact_id: '42', group: 'Family' }, /already in Family/);
    await refused('ink_remove_contact_from_group', { contact_id: '42', group: 'Friends' }, /not in a group "Friends"/);
    await refused('ink_remove_contact_from_group', { contact_id: '43', group: 'Family' }, /not in a group "Family"/);
    await refused('ink_add_contact_to_group', { contact_id: '42', group: 'Family' }, /no group/, {
      ...READS,
      '/group_type/list': undefined,
    });
  });
});

const EVERY: Array<[string, Record<string, unknown>]> = [
  ['ink_delete_contact', {}],
  ['ink_upsert_occasion', { occasion: 'Birthday', month: 1, day: 2 }],
  ['ink_delete_occasion', { occasion_id: '700' }],
  ['ink_add_contact_to_group', { group: 'Friends' }],
  ['ink_remove_contact_from_group', { group: 'Family' }],
];
describe.each(EVERY)('%s', (tool, args) => {
  it('refuses an unknown contact', async () => {
    await refused(tool, { contact_id: '999', ...args }, /no contact with id 999/);
    await refused(tool, { contact_id: '42', ...args }, /no contact with id 42/, { '/addressbook/read': undefined });
  });

  it('writes nothing when the confirmation is declined', async () => {
    const { harness, writes } = setup(READS, ELICIT_DECLINE);
    const h = await harness;
    await h.callTool(tool, { contact_id: '42', ...args });
    await h.close();
    expect(writes()).toEqual([]);
  });
});
