import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { scrub } from './_scrub.js';

const DIR = new URL('fixtures/', import.meta.url);

describe('recorded fixtures', () => {
  // This repo is public: a fixture must hold no real account data.
  it.each(readdirSync(DIR))('%s is fully scrubbed', (file) => {
    const saved = JSON.parse(readFileSync(new URL(file, DIR), 'utf8')) as unknown;
    expect(scrub(saved)).toEqual(saved);
  });

  it('replaces account, payment and order details', () => {
    const real = {
      unique_code: 'ab12cd34ef56ab12', joined_at: 1700000000, state: 'NV', created: '3/4/25 9:15am', dtUpdated: '3/4/25',
      payment: { method: 'ApplePay', card_type: 'Visa', last_4: '4242', description: 'Visa - 4242', token: 'x' },
      order: { id_display: '123456789012', ordered_timestamp: '1700000000', ordered_date: 'Sunday, March 2nd', total: 1234 },
      items: [{ item_id: 19000000, photo_id: 1012000000, date_created: '2025-03-04 09:15:00', status: 'Expected Delivery: Tue, March 4, 2025' }],
    };
    expect(scrub(real)).toEqual({
      unique_code: 'REDACTED', joined_at: 1767614400, state: 'CA', created: '1/5/26 12:00pm', dtUpdated: '1/5/26',
      payment: { method: 'Card', card_type: 'Card', last_4: '0000', description: 'Card - 0000', token: 'redacted' },
      order: { id_display: expect.stringMatching(/^1\d{3}$/), ordered_timestamp: '1767614400', ordered_date: 'Monday, January 5', total: 400 },
      items: [{ item_id: expect.any(Number), photo_id: expect.any(Number), date_created: '2026-01-05 12:00:00', status: 'Expected Delivery: Monday, January 5, 2026' }],
    });
  });
});
