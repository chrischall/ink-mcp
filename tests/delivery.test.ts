import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTestHarness, parseToolResult, textOf } from '@chrischall/mcp-utils/test';
import type { InkClient } from '../src/client.js';
import { registerDeliveryTools } from '../src/tools/delivery.js';

const ITEM = { item_id: 'i1', title: 'Breakdance Gpa', template_name: 'ink_premium_portrait', subproduct_id: 12857, price: 400 };
const ADA = { id: '11', name: 'Ada Example', formatted_address: '1 Main St\nTown, NC 28200', verification_status: 'verified', street1: '1 Main St', city: 'Town', state: 'NC', postalcode: '28200-1234', country: 'UNITED STATES' };
const BO = { id: '22', name: 'Bo Example', formatted_address: 'Gatan 1\n111 30 Stad\nSWEDEN', verification_status: 'manual', is_international: true };
const CY = { id: '33', name: 'Cy Example', formatted_address: 'PO Box 1', verification_status: 'manual', is_international: false };
const PRICE = { subtotal: 800, tax: 62, shipping: 100, discount: 0, total: 962, fp_bucks_used_in_cents: 0 };
const ONE = {
  recipients: [{ contact_id: 11 }],
  price: { subtotal: 400, tax: 33, shipping: 0, total: 433 },
  billing: { have_billinginfo: true },
  user_address: { street1: 'SECRET' },
  shipping: {
    selected: { title: 'USPS First Class', min_arrival_date: '2026-12-22', max_arrival_date: '2026-12-28' },
    options: [
      { title: 'USPS First Class', price: 0, min_arrival_date: '2026-12-22', max_arrival_date: '2026-12-28', is_tracked: false },
      { title: 'Lightning', price: 1500, min_arrival_date: '2026-12-17', max_arrival_date: '2026-12-17', is_tracked: true },
      { title: 'Select a Date', price: 0 },
    ],
  },
};
const TWO = { recipients: [{ contact_id: 11, delivery_estimate: 'Dec 22-28' }, { contact_id: 22, delivery_estimate: 'Dec 24-Jan 6' }], price: PRICE };

async function open(o: { cart?: unknown; quote?: unknown; dpv?: unknown } = {}) {
  const calls: Array<{ path: string; body?: any }> = [];
  const client = {
    async get(path: string) {
      calls.push({ path: `GET ${path}` });
      return { items: o.cart ?? [ITEM] };
    },
    async post(path: string, body: unknown) {
      calls.push({ path, body });
      if (path === '/addressbook/read') return { recipients: [ADA, BO, CY] };
      if (path === '/billing/cart/info') return o.quote;
      if (path === '/address/dpv') return o.dpv;
      throw new Error(`unexpected ${path}`);
    },
  };
  const h = await createTestHarness((s) => registerDeliveryTools(s, client as unknown as InkClient));
  const call = async (tool: string, args: Record<string, unknown>) => {
    const r = (await h.callTool(tool, args)) as never;
    await h.close();
    return { json: () => parseToolResult(r) as any, text: textOf(r) };
  };
  return { call, calls };
}

describe('ink_quote_card', () => {
  it('confirms one recipient, the price and the shipping options', async () => {
    const { call, calls } = await open({ quote: ONE });
    const r = await call('ink_quote_card', { contact_ids: ['11'] });
    expect(r.json()).toEqual({
      card: 'Breakdance Gpa',
      format: 'flat',
      recipients: [{ contact_id: '11', name: 'Ada Example', address: '1 Main St\nTown, NC 28200', address_status: 'verified', arrives: '2026-12-22 to 2026-12-28' }],
      price_usd: { cards: 4, postage: 0, tax: 0.33, total: 4.33 },
      shipping_options: [
        { title: 'USPS First Class', price_usd: 0, arrives: '2026-12-22 to 2026-12-28', tracked: false },
        { title: 'Lightning', price_usd: 15, arrives: '2026-12-17', tracked: true },
        { title: 'Select a Date', price_usd: 0, tracked: false },
      ],
      note: expect.stringMatching(/Nothing was ordered.*cart does not keep/s),
    });
    expect(r.text).not.toMatch(/SECRET|billing/);
    expect(calls.at(-1)!.body).toMatchObject({ subproduct_id: '12857', template: 'ink_premium_portrait', addressbook_ids: '[11]', quantity: '1' });
  });

  it('gives each of several recipients an estimate, and flags an unverified address', async () => {
    const { call } = await open({ quote: { ...TWO, price: { ...PRICE, discount: 50, envelopes: 25 } } });
    const q = (await call('ink_quote_card', { contact_ids: ['11', '22'] })).json();
    expect(q.recipients.map((r: any) => [r.name, r.address_status, r.arrives])).toEqual([
      ['Ada Example', 'verified', 'Dec 22-28'],
      ['Bo Example', 'manual', 'Dec 24-Jan 6'],
    ]);
    expect(q.address_note).toBe('Ink cannot verify addresses outside the United States, so check this with the user: Bo Example.');
    expect(q.price_usd).toEqual({ cards: 8, postage: 1, tax: 0.62, total: 9.62, discount: 0.5, envelopes: 0.25 });
    expect(q).not.toHaveProperty('shipping_options');
  });

  it('offers the address check only for a US address', async () => {
    const { call } = await open({ quote: { ...TWO, recipients: [{ contact_id: 22 }, { contact_id: 33 }] } });
    const { address_note } = (await call('ink_quote_card', { contact_ids: ['22', '33'] })).json();
    expect(address_note).toMatch(/address of Cy Example; ink_verify_address can check it\. Ink cannot verify.*: Bo Example\.$/);
  });

  it('prices a card in a format this server cannot build', async () => {
    const { call } = await open({ cart: [{ ...ITEM, template_name: 'ink_pack' }], quote: ONE });
    expect((await call('ink_quote_card', { contact_ids: ['11'] })).json()).toMatchObject({ format: 'ink_pack' });
  });

  it.each([
    ['the cart is empty', { cart: [] }, ['11'], /cart is empty/],
    ['the cart holds more than one card', { cart: [ITEM, ITEM] }, ['11'], /one card/],
    ['a contact is not in the address book', {}, ['11', '99'], /no contact with id 99/],
    ['a contact is listed twice', {}, ['11', '11'], /more than once/],
  ])('refuses before pricing when %s', async (_n, o, contact_ids, re) => {
    const { call, calls } = await open(o);
    expect((await call('ink_quote_card', { contact_ids })).text).toMatch(re);
    expect(calls.some((c) => c.path.startsWith('/billing'))).toBe(false);
  });

  it.each([
    ['names someone else', { ...ONE, recipients: [{ contact_id: 22 }] }],
    ['leaves someone out', { ...TWO, recipients: [] }],
    ['is empty', null],
  ])('does not claim a recipient when the reply %s', async (_n, quote) => {
    const { call } = await open({ quote });
    expect((await call('ink_quote_card', { contact_ids: ['11'] })).text).toMatch(/did not confirm/);
  });
});

describe('ink_verify_address', () => {
  const TYPED = { street1: '233 s wacker dr', city: 'Chicago', state: 'IL', postalcode: '60601' };
  const FOUND = { street1: '233 S Wacker Dr', street2: '', city: 'Chicago', state: 'IL', postalcode: '60606-6311', verification_status: 'dpv', analysis: { vacant: 'N' } };

  it('gives the postal form and says what Ink corrected', async () => {
    const { call, calls } = await open({ dpv: { address: FOUND } });
    expect((await call('ink_verify_address', TYPED)).json()).toEqual({
      status: 'verified',
      address: { street1: '233 S Wacker Dr', city: 'Chicago', state: 'IL', postalcode: '60606-6311' },
      corrected: { postalcode: { from: '60601', to: '60606-6311' } },
    });
    expect(calls[0]!.body).toMatchObject({ ...TYPED, country: 'United States' });
  });

  it('reports a corrected city, but not an added ZIP+4', async () => {
    const { call } = await open({ dpv: { address: FOUND } });
    const r = (await call('ink_verify_address', { ...TYPED, city: 'Chicgo', postalcode: '60606' })).json();
    expect(r.corrected).toEqual({ city: { from: 'Chicgo', to: 'Chicago' } });
  });

  it('says when Ink supplied a missing postal code', async () => {
    const { call } = await open({ dpv: { address: FOUND } });
    const { postalcode: _omitted, ...typed } = TYPED;
    expect((await call('ink_verify_address', typed)).json().corrected).toEqual({ postalcode: { from: '', to: '60606-6311' } });
  });

  it('reports no correction for an address without a postal code', async () => {
    const abroad = { street1: '1 Nathan Rd', city: 'Kowloon', country: 'Hong Kong' };
    const { call } = await open({ dpv: { address: { ...abroad, postalcode: '', verification_status: 'dpv', verification_status_extra: 'unconfirm' } } });
    const r = (await call('ink_verify_address', abroad)).json();
    expect(r).toMatchObject({ status: 'not_confirmed' });
    expect(r).not.toHaveProperty('corrected');
  });

  it('checks a saved contact, changing nothing', async () => {
    const { call, calls } = await open({ dpv: { address: { ...FOUND, street1: '1 Main St', city: 'Town', state: 'NC', postalcode: '28200-1234', analysis: { vacant: 'Y' } } } });
    const r = (await call('ink_verify_address', { contact_id: '11' })).json();
    expect(r).toMatchObject({ status: 'verified', contact: 'Ada Example', vacant: true });
    expect(r).not.toHaveProperty('corrected');
    expect(calls.map((c) => c.path)).toEqual(['/addressbook/read', '/address/dpv']);
  });

  it('does not repeat Ink\'s "verified" for an address it could not confirm', async () => {
    const { call } = await open({ dpv: { address: { ...FOUND, verification_status_extra: 'unconfirm' } } });
    expect((await call('ink_verify_address', { ...TYPED, country: 'Sweden' })).json()).toMatchObject({ status: 'not_confirmed', reason: expect.stringMatching(/outside the United States/) });
  });

  it('passes on why an address failed', async () => {
    const extras = { suggested_addresses_subtitle: 'The apartment, suite, or floor number is missing.', suggest_secondary_number: true };
    const { call } = await open({ dpv: { address: { ...FOUND, verification_status: 'unverified', extras } } });
    expect((await call('ink_verify_address', TYPED)).json()).toMatchObject({ status: 'not_deliverable', reason: extras.suggested_addresses_subtitle });
  });

  it.each([
    ['nothing to check', {}, /needs street1, city/],
    ['both a contact and an address', { contact_id: '11', street1: 'x' }, /not both/],
    ['an unknown contact', { contact_id: '99' }, /no contact with id 99/],
    ['no answer from Ink', TYPED, /did not check/],
  ])('refuses %s', async (_n, args, re) => {
    const { call } = await open({ dpv: null });
    expect((await call('ink_verify_address', args)).text).toMatch(re);
  });
});

it('calls nothing under /billing but the price check', () => {
  const root = join(import.meta.dirname, '../src');
  const source = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => readFileSync(join(root, f), 'utf8'))
    .join('\n');
  const paths = [...source.matchAll(/['"`](\/(?:billing|checkout|payment|order\/(?!list))[^'"`]*)/g)].map((m) => m[1]);
  expect([...new Set(paths)]).toEqual(['/billing/cart/info']);
});
