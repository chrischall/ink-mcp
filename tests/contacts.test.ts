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
      '/event_type/list': {},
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
      '/group_type/list': {},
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
    await refused(tool, { contact_id: '42', ...args }, /no contact with id 42/, { '/addressbook/read': {} });
  });

  it('writes nothing when the confirmation is declined', async () => {
    const { harness, writes } = setup(READS, ELICIT_DECLINE);
    const h = await harness;
    await h.callTool(tool, { contact_id: '42', ...args });
    await h.close();
    expect(writes()).toEqual([]);
  });
});

describe('ink_upsert_contact (confirm-gated write)', () => {
  const saved = {
    id: '42', name: 'Ada Lovelace', street1: '1 Example St', street2: 'Apt 2', city: 'Springfield', state: 'TX',
    postalcode: '00000', country: 'United States', relationship_id: '2', you: false, ra_name_hidden: true,
  };
  const created = { name: 'Ada Lovelace', street1: '1 Example St', city: 'Springfield', postalcode: '00000' };

  function writeClient(recipients: unknown[] = [saved]) {
    const post = vi.fn(async (path: string, body: Record<string, unknown> = {}) =>
      path === '/addressbook/read' ? { recipients } : { success: true, ...body },
    );
    const writes = () => post.mock.calls.filter(([path]) => path !== '/addressbook/read');
    return { client: { get: vi.fn(), post } as unknown as InkClient, writes };
  }
  const harness = (client: InkClient, elicit?: typeof ELICIT_DECLINE) =>
    createTestHarness((s) => registerContactTools(s, client), elicit);

  it('previews without writing, then creates via /addressbook/create on confirm', async () => {
    const { client, writes } = writeClient();
    const h = await harness(client);
    const args = { ...created, street2: '' };
    const preview = await confirmPreview(h, 'ink_upsert_contact', args);
    expect(preview.confirmToken).toBeTruthy();
    expect(writes()).toEqual([]);
    const done = await callConfirmed(h, 'ink_upsert_contact', args);
    // Exact body: no id, and the empty street2 is left out as the app does.
    expect(writes()).toEqual([
      ['/addressbook/create', { ...created, ra_name_hidden: false, you: 0, forced: false }],
    ]);
    expect(textOf(done)).toContain('Ada Lovelace');
    await h.close();
  });

  it('an update sends the whole saved record with only the given fields changed', async () => {
    const { client, writes } = writeClient();
    const h = await harness(client);
    await callConfirmed(h, 'ink_upsert_contact', { contact_id: '42', city: 'Durham' });
    expect(writes()).toEqual([['/addressbook/update', { ...saved, city: 'Durham', you: 0, forced: false }]]);
    await h.close();
  });

  it('an update can clear street2, change the relationship, and keeps the "you" flag', async () => {
    const { client, writes } = writeClient([{ ...saved, you: true }]);
    const h = await harness(client);
    await callConfirmed(h, 'ink_upsert_contact', { contact_id: '42', street2: '', relationship_id: 7 });
    const { street2: _cleared, ...rest } = saved;
    expect(writes()).toEqual([['/addressbook/update', { ...rest, relationship_id: 7, you: 1, forced: false }]]);
    await h.close();
  });

  it('force: true sends forced: true and says so in the preview', async () => {
    const { client, writes } = writeClient();
    const h = await harness(client);
    const args = { contact_id: '42', street1: '8 New Build Way', force: true };
    const preview = JSON.stringify(await confirmPreview(h, 'ink_upsert_contact', args));
    expect(preview).toContain('even if Ink');
    expect(preview).toContain('"forced":true');
    expect(writes()).toEqual([]);
    await callConfirmed(h, 'ink_upsert_contact', args);
    expect(writes()).toEqual([['/addressbook/update', { ...saved, street1: '8 New Build Way', you: 0, forced: true }]]);
    await h.close();
  });

  it('force: false leaves the postal check on', async () => {
    const { client, writes } = writeClient();
    const h = await harness(client);
    const preview = JSON.stringify(await confirmPreview(h, 'ink_upsert_contact', { ...created, force: false }));
    expect(preview).not.toContain('even if Ink');
    await callConfirmed(h, 'ink_upsert_contact', { ...created, force: false });
    expect(writes()).toEqual([['/addressbook/create', { ...created, ra_name_hidden: false, you: 0, forced: false }]]);
    await h.close();
  });

  it('names the contact by id in the preview when the saved record has no name', async () => {
    const { client } = writeClient([{ id: '42', city: 'Springfield' }]);
    const h = await harness(client);
    const preview = await confirmPreview(h, 'ink_upsert_contact', { contact_id: '42', city: 'Durham' });
    expect(JSON.stringify(preview)).toContain('Update contact 42');
    await h.close();
  });

  it.each([[[saved]], [[]]])('refuses to update a contact that is not in the address book', async (book) => {
    const { client, writes } = writeClient(book);
    const h = await harness(client);
    const res = await h.callTool('ink_upsert_contact', { contact_id: '999', city: 'Durham' });
    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(textOf(res)).toMatch(/no contact with id 999/);
    expect(writes()).toEqual([]);
    await h.close();
  });

  it.each(['name', 'street1', 'city', 'postalcode'])('refuses a create without %s', async (field) => {
    const { client, writes } = writeClient();
    const h = await harness(client);
    const res = await h.callTool('ink_upsert_contact', { ...created, [field]: '' });
    expect((res as { isError?: boolean }).isError).toBe(true);
    expect(textOf(res)).toContain(field);
    expect(writes()).toEqual([]);
    await h.close();
  });

  it('writes nothing when the confirmation is declined', async () => {
    const { client, writes } = writeClient();
    const h = await harness(client, ELICIT_DECLINE);
    await h.callTool('ink_upsert_contact', created);
    expect(writes()).toEqual([]);
    await h.close();
  });
});
