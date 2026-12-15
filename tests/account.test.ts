import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestHarness, parseToolResult } from '@chrischall/mcp-utils/test';
import type { InkClient } from '../src/client.js';
import { registerAccountTools } from '../src/tools/account.js';

// Recorded fixtures: real Ink responses with uid/device_id/emails/addresses/
// phones/card-messages/asset-image URLs scrubbed (see scripts/mkfixtures.mjs).
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'));

// Route each POST path to its fixture. Reads that filter a list endpoint
// (get_contact, get_order) hit the same fixture as the list tool.
function clientFor(routes: Record<string, unknown>): InkClient {
  return {
    get: vi.fn(async (path: string) => routes[path]),
    post: vi.fn(async (path: string) => routes[path]),
  } as unknown as InkClient;
}

const ROUTES: Record<string, unknown> = {
  '/user/info': fixture('user_info'),
  '/addressbook/read': fixture('addressbook_read'),
  '/order/list': fixture('order_list'),
};

async function call(tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const h = await createTestHarness((s) => registerAccountTools(s, clientFor(ROUTES)));
  const res = parseToolResult(await h.callTool(tool, args));
  await h.close();
  return res;
}

// A thrown McpToolError surfaces as an error result (isError + text), not a
// rejection — assert on the rendered text.
async function expectToolError(tool: string, args: Record<string, unknown>, re: RegExp): Promise<void> {
  const h = await createTestHarness((s) => registerAccountTools(s, clientFor(ROUTES)));
  const out = (await h.callTool(tool, args)) as { isError?: boolean; content: Array<{ text: string }> };
  await h.close();
  expect(out.isError).toBe(true);
  expect(out.content.map((c) => c.text).join('\n')).toMatch(re);
}

// Pin "today" so holiday/occasion annotation is deterministic.
beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T12:00:00Z'));
});
afterAll(() => vi.useRealTimers());

describe('ink_get_account', () => {
  it('summarises profile, credits and addresses; never leaks credentials', async () => {
    const r = (await call('ink_get_account')) as Record<string, any>;
    expect(r).toMatchObject({
      email: 'user@example.com',
      country: 'UNITED STATES',
      credits: { credit_count: 0, fp_credits: 0, fp_bucks: 0 },
    });
    expect(r.member_since).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(r.mailing_address).toMatchObject({ state: 'CA' });
  });

  it('drops credential-shaped fields (session_key / braze_jwt / auto_login_hash) even in full view', async () => {
    // Full view runs redactSensitiveDeep, so a user/info payload carrying these
    // keys never emits them — assert on the key names, not on any value.
    const withCreds = {
      ...(fixture('user_info') as object),
      session_key: 'SK', // a plain api key — matches /key/
      auto_login_hash: 'AH', // explicit deny-list entry
      braze_jwt: 'BJ', // matches /jwt/
    };
    const h = await createTestHarness((s) => registerAccountTools(s, clientFor({ '/user/info': withCreds })));
    const full = JSON.stringify(parseToolResult(await h.callTool('ink_get_account', { view: 'full' })));
    await h.close();
    for (const bad of ['session_key', 'auto_login_hash', 'braze_jwt'])
      expect(full, `${bad} dropped`).not.toContain(bad);
  });
});

describe('ink_list_address_book', () => {
  it('maps groups to names and annotates occasions with a computed next date', async () => {
    const r = (await call('ink_list_address_book')) as Record<string, any>;
    expect(typeof r.count).toBe('number');
    const withOcc = r.contacts.find((c: any) => c.occasions.length > 0);
    expect(withOcc.groups).toContain('Family');
    const christmas = withOcc.occasions.find((o: any) => o.name === 'Christmas');
    expect(christmas).toMatchObject({ month: 12, day: 25, next_date: '2026-12-25' });
  });
});

describe('ink_get_contact', () => {
  it('returns one contact by id and errors on an unknown id', async () => {
    const list = (await call('ink_list_address_book')) as Record<string, any>;
    const id = String(list.contacts[0].id);
    const one = (await call('ink_get_contact', { contact_id: id })) as Record<string, any>;
    expect(String(one.id)).toBe(id);
    await expectToolError('ink_get_contact', { contact_id: 'nope-999' }, /no contact/);
  });
});

describe('ink_list_occasions', () => {
  it('flattens contact events, sorted by next date, with contact attached', async () => {
    const r = (await call('ink_list_occasions')) as Record<string, any>;
    expect(r.count).toBeGreaterThan(0);
    expect(r.occasions[0]).toHaveProperty('contact_id');
    expect(r.occasions[0]).toHaveProperty('next_date');
    const dates = r.occasions.map((o: any) => o.next_date ?? '9999');
    expect(dates).toEqual([...dates].sort());
  });
});

describe('ink_list_orders / ink_get_order', () => {
  it('lists orders with Ink\'s can_cancel flag and the recipient summary', async () => {
    const r = (await call('ink_list_orders')) as Record<string, any>;
    expect(typeof r.order_count).toBe('number');
    const o = r.orders[0];
    expect(o).toHaveProperty('can_cancel');
    expect(o).toHaveProperty('status_text');
    expect(o.recipient).toMatchObject({ name: expect.any(String) });
    // reference_id ends in _id but is an order reference, not a secret: the
    // recursive sanitizer must keep it (it is on the ALLOW list).
    expect(o.reference_id).toBeTruthy();
  });

  it('gets one order by id and errors on an unknown id', async () => {
    const list = (await call('ink_list_orders')) as Record<string, any>;
    const id = String(list.orders[0].order_id);
    const one = (await call('ink_get_order', { order_id: id })) as Record<string, any>;
    expect(String(one.order_id)).toBe(id);
    await expectToolError('ink_get_order', { order_id: '0' }, /no order/);
  });

  it('strips asset-preview media URLs from the compact order view', async () => {
    expect(JSON.stringify(await call('ink_list_orders'))).not.toContain('preview.example.com');
  });
});

// ---- full views and defensive branches --------------------------------

async function callWith(routes: Record<string, unknown>, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const h = await createTestHarness((s) => registerAccountTools(s, clientFor(routes)));
  const res = parseToolResult(await h.callTool(tool, args));
  await h.close();
  return res;
}

describe('full views', () => {
  it('each list/get tool returns the raw payload for view: full', async () => {
    expect(await call('ink_list_address_book', { view: 'full' })).toMatchObject({ count: expect.anything() });
    expect(await call('ink_list_occasions', { view: 'full' })).toHaveProperty('recipients');
    const ordersFull = (await call('ink_list_orders', { view: 'full' })) as Record<string, any>;
    expect(ordersFull).toHaveProperty('orders');
    const contactId = String(((await call('ink_list_address_book')) as any).contacts[0].id);
    expect(await call('ink_get_contact', { contact_id: contactId, view: 'full' })).toHaveProperty('id');
    const orderId = String(ordersFull.orders[0].order_id);
    expect(await call('ink_get_order', { order_id: orderId, view: 'full' })).toHaveProperty('order_id');
  });
});

describe('order payment details', () => {
  const HIDDEN = /card_type|last_4|thread_key|4242|Visa/;

  // The fixture's order, with recognizable payment values in the object and in a JSON string.
  function ordersWithPayment(): Record<string, any> {
    const data = structuredClone(ROUTES['/order/list']) as Record<string, any>;
    data.thread_key = 'T';
    const payment = { method: 'Card', card_type: 'Visa', last_4: '4242', description: 'Visa - 4242' };
    data.orders[0].gifts_details.payment = payment;
    data.orders[0].extra = JSON.stringify({ payment, photo_id: 9 });
    return data;
  }

  it.each([undefined, 'full'])('are in neither order tool (view: %s)', async (view) => {
    const routes = { '/order/list': ordersWithPayment() };
    const order_id = String(routes['/order/list'].orders[0].order_id);
    expect(JSON.stringify(await callWith(routes, 'ink_list_orders', { view }))).not.toMatch(HIDDEN);
    expect(JSON.stringify(await callWith(routes, 'ink_get_order', { order_id, view }))).not.toMatch(HIDDEN);
  });

  it('are all that the full views leave out', async () => {
    const data = ordersWithPayment();
    const expected = structuredClone(data);
    delete expected.thread_key;
    expected.orders[0].extra = JSON.stringify({ payment: { method: 'Card' }, photo_id: 9 });
    for (const o of expected.orders) if (o.gifts_details?.payment) o.gifts_details.payment = { method: 'Card' };
    const routes = { '/order/list': data };
    expect(await callWith(routes, 'ink_list_orders', { view: 'full' })).toEqual(expected);
    const order_id = String(data.orders[0].order_id);
    expect(await callWith(routes, 'ink_get_order', { order_id, view: 'full' })).toEqual(expected.orders[0]);
  });
});

describe('defensive and fallback branches', () => {
  it('ink_get_account falls back to firstname+lastname and tolerates missing fields', async () => {
    const r = (await callWith(
      { '/user/info': { firstname: 'Grace', lastname: 'Hopper' } },
      'ink_get_account',
    )) as Record<string, any>;
    expect(r.name).toBe('Grace Hopper');
    expect(r.member_since).toBeUndefined();
    expect(r.mailing_address).toBeUndefined();
  });

  it('empty payloads do not throw', async () => {
    expect(await callWith({ '/user/info': {} }, 'ink_get_account')).toBeTruthy();
    expect((await callWith({ '/addressbook/read': {} }, 'ink_list_address_book')) as any).toMatchObject({
      contacts: [],
    });
    expect((await callWith({ '/addressbook/read': {} }, 'ink_list_occasions')) as any).toMatchObject({
      count: 0,
    });
    expect((await callWith({ '/order/list': undefined }, 'ink_list_orders')) as any).toMatchObject({ orders: [] });
  });

  it('orders without gifts_details or a recipient default can_cancel false', async () => {
    const r = (await callWith(
      { '/order/list': { orders: [{ order_id: 5, description: 'Card' }] } },
      'ink_list_orders',
    )) as Record<string, any>;
    expect(r.orders[0]).toMatchObject({ can_cancel: false });
    expect(r.orders[0].recipient).toBeUndefined();
  });

  it('occasions tolerate non-string names / non-numeric dates and fall back to contact name', async () => {
    const routes = {
      '/addressbook/read': {
        recipients: [{ id: 9, name: 'Katherine', events: [{ name: 42, month: 'x', day: null }] }],
      },
    };
    const r = (await callWith(routes, 'ink_list_occasions')) as Record<string, any>;
    expect(r.occasions[0]).toMatchObject({ contact: 'Katherine', occasion: '' });
  });

  it('contact groups drop null names; occasions tolerate non-typed events', async () => {
    const routes = {
      '/addressbook/read': {
        count: 1,
        recipients: [
          {
            id: 7,
            name: 'Jean',
            groups: [{ name: null }, { name: 'Friends' }],
            events: [{ name: 123, month: 'q', day: undefined }],
          },
        ],
      },
    };
    const r = (await callWith(routes, 'ink_list_address_book')) as Record<string, any>;
    expect(r.contacts[0].groups).toEqual(['Friends']);
    expect(r.contacts[0].occasions[0]).toMatchObject({ name: '', month: 0, day: 0 });
  });

  it('contacts missing groups/events arrays are tolerated', async () => {
    const routes = { '/addressbook/read': { count: 1, recipients: [{ id: 3, name: 'Solo' }] } };
    const list = (await callWith(routes, 'ink_list_address_book')) as Record<string, any>;
    expect(list.contacts[0]).toMatchObject({ groups: [], occasions: [] });
    const one = (await callWith(routes, 'ink_get_contact', { contact_id: '3' })) as Record<string, any>;
    expect(one).toMatchObject({ groups: [], occasions: [] });
  });

  it('single-item tools error cleanly when the list endpoint returns nothing', async () => {
    const h1 = await createTestHarness((s) => registerAccountTools(s, clientFor({ '/addressbook/read': {} })));
    expect(((await h1.callTool('ink_get_contact', { contact_id: '1' })) as any).isError).toBe(true);
    await h1.close();
    const h2 = await createTestHarness((s) => registerAccountTools(s, clientFor({ '/order/list': undefined })));
    expect(((await h2.callTool('ink_get_order', { order_id: '1' })) as any).isError).toBe(true);
    await h2.close();
  });

  it('occasions with no computed date sort to the end', async () => {
    const routes = {
      '/addressbook/read': {
        recipients: [
          { id: 1, name: 'A', events: [{ name: 'Birthday', month: 0, day: 0 }] },
          { id: 2, name: 'B', events: [{ name: 'Anniversary', month: 0, day: 0 }] },
          { id: 3, name: 'C' }, // no events key → exercises the `?? []` default
        ],
      },
    };
    const r = (await callWith(routes, 'ink_list_occasions')) as Record<string, any>;
    expect(r.count).toBe(2);
    expect(r.occasions.every((o: any) => o.next_date === undefined)).toBe(true);
  });

});

describe('what the contact and occasion writes need from the reads', () => {
  const book = {
    count: 1,
    relationships: [{ id: 2, title: 'Father' }, { id: 3, title: 'Mother' }],
    recipients: [
      { id: '42', name: 'Ada', relationship_id: '3', events: [{ id: '700', name: 'Birthday', month: 3, day: 14 }] },
      { id: '43', name: 'Bob', relationship_id: '99' },
    ],
  };
  const read = async (tool: string, args = {}) => {
    const h = await createTestHarness((s) => registerAccountTools(s, clientFor({ '/addressbook/read': book })));
    const out = parseToolResult(await h.callTool(tool, args)) as any;
    await h.close();
    return out;
  };

  it('shows relationship names and occasion ids', async () => {
    const list = await read('ink_list_address_book');
    expect(list.relationships).toEqual([{ id: 2, title: 'Father' }, { id: 3, title: 'Mother' }]);
    expect(list.contacts[0]).toMatchObject({ relationship: 'Mother', occasions: [{ occasion_id: '700' }] });
    expect(list.contacts[1]).not.toHaveProperty('relationship');
    expect(await read('ink_get_contact', { contact_id: '42' })).toMatchObject({ relationship: 'Mother' });
    expect((await read('ink_list_occasions')).occasions[0]).toMatchObject({ contact_id: '42', occasion_id: '700' });
  });
});

describe('canceled orders and paging', () => {
  const orderClient = () => {
    const post = vi.fn(async (_path: string, _body?: object) => ({ orders: [{ order_id: '1', canceled: true }], order_count: 1 }));
    return { post, client: { get: vi.fn(), post } as unknown as InkClient };
  };

  it('ink_list_orders asks for canceled orders and a page only when told to', async () => {
    const { post, client } = orderClient();
    const h = await createTestHarness((s) => registerAccountTools(s, client));
    await h.callTool('ink_list_orders');
    await h.callTool('ink_list_orders', { include_canceled: true, page: 2 });
    expect(post.mock.calls).toEqual([
      ['/order/list', {}],
      ['/order/list', { include_canceled: 1, page: 2 }],
    ]);
    await h.close();
  });

  it('ink_get_order takes the numeric id that ink_list_orders returns, and looks through every page', async () => {
    const pages: Record<number, number[]> = { 1: [11, 12], 2: [21], 3: [31] };
    const post = vi.fn(async (_path: string, body: { page?: number }) => ({
      page_count: 3,
      orders: pages[body.page ?? 1]!.map((order_id) => ({ order_id })),
    }));
    const h = await createTestHarness((s) => registerAccountTools(s, { post } as unknown as InkClient));
    expect(parseToolResult(await h.callTool('ink_get_order', { order_id: 21 }))).toMatchObject({ order_id: 21 });
    expect(post.mock.calls.map(([, body]) => body)).toEqual([{ include_canceled: 1 }, { include_canceled: 1, page: 2 }]);
    post.mockClear();
    expect(((await h.callTool('ink_get_order', { order_id: 99 })) as { isError?: boolean }).isError).toBe(true);
    expect(post).toHaveBeenCalledTimes(3);
    await h.close();
  });

  it('ink_get_order finds a canceled order', async () => {
    const { post, client } = orderClient();
    const h = await createTestHarness((s) => registerAccountTools(s, client));
    expect(parseToolResult(await h.callTool('ink_get_order', { order_id: '1' }))).toMatchObject({ canceled: true });
    expect(post).toHaveBeenCalledWith('/order/list', { include_canceled: 1 });
    await h.close();
  });
});
