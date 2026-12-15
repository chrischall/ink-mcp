// Replaces personal data in a recorded Ink reply with fixed fakes, for scripts/mkfixtures.mjs.
//
// Scrubbing twice changes nothing, so tests/fixtures.test.ts can check the saved files by scrubbing them again.
// Group and occasion labels ("Family", "Christmas") are kept: they are not personal.

const FAKE: Record<string, string> = {
  email: 'user@example.com',
  name: 'Ada Lovelace',
  firstname: 'Ada',
  lastname: 'Lovelace',
  salutation: 'Ada',
  company: '',
  street1: '1 Example St',
  street2: '',
  city: 'Springfield',
  state: 'CA',
  postalcode: '00000',
  formatted_address: '1 Example St, Springfield',
  formatted_address_name: 'Ada Lovelace',
  phone: '555-0100',
  message: 'Happy holidays from our family to yours!',
  custom_messages: '',
};
const FAKE_PAYMENT: Record<string, string> = { method: 'Card', card_type: 'Card', last_4: '0000', description: 'Card - 0000' };
const TOKEN_KEY = /(session_key|auto_login_hash|jwt|thread_key|unique_base_id|unique_code|event_hash)/i;
const ID_KEY = /(addressbook_id|order_id|reference_id|photo_id|item_id|print_id|user_id|^id$|^id_display$)/i;
const MONEY_KEY = /^(price|price_per_unit|subtotal|tax|total)$/i;
const MAX_STR = 140;

const FAKE_TIME = 1767614400; // 2026-01-05T12:00:00Z, a Monday
const WEEKDAY = '(?:Mon|Tues?|Wed(?:nes)?|Thu(?:rs)?|Fri|Sat(?:ur)?|Sun)(?:day)?';
const MONTH = '(?:January|February|March|April|May|June|July|August|September|October|November|December)';

const VALUE_SCRUB: Array<[RegExp, string | ((...found: string[]) => string)]> = [
  [/https?:\/\/[^\s"]*(?:freeprints|preview|cdn|content|asset)[^\s"]*/gi, 'https://preview.example.com/card.png'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'user@example.com'],
  [/\b[A-Z0-9]{52}\b/g, 'UID'.padEnd(52, 'X')],
  [/\b[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\b/gi, '00000000-0000-0000-0000-000000000000'],
  [/\b\+?1?[-.\s(]*\d{3}[-.\s)]*\d{3}[-.\s]*\d{4}\b/g, '555-0100'],
  [/\b\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\b/g, '2026-01-05 12:00:00'],
  [/\b\d{1,2}\/\d{1,2}\/\d\d( \d{1,2}:\d\d[ap]m)?\b/g, (_, time) => (time ? '1/5/26 12:00pm' : '1/5/26')],
  [new RegExp(`\\b${WEEKDAY}, ${MONTH} \\d{1,2}(?:st|nd|rd|th)?(, \\d{4})?`, 'g'), (_, year) => `Monday, January 5${year ? ', 2026' : ''}`],
];

let nextId = 1000;
function fakeId(id: string | number): string | number {
  const n = Number(id);
  if (n > 1000 && n < 10_000) return id; // already a fake one
  return typeof id === 'number' ? ++nextId : String(++nextId);
}

function scrubText(text: string): string {
  let s = text;
  for (const [pattern, fake] of VALUE_SCRUB) s = s.replace(pattern, fake as string);
  return s.length > MAX_STR ? `${s.slice(0, 48).replace(/[0-9a-f]{16,}/gi, 'HASH')}…` : s;
}

export function scrub(value: unknown, key = ''): unknown {
  if (Array.isArray(value)) return value.map((v) => scrub(v, key));
  if (value && typeof value === 'object') {
    const fields = value as Record<string, unknown>;
    if (key === 'payment') return Object.fromEntries(Object.keys(fields).map((k) => [k, FAKE_PAYMENT[k] ?? 'redacted']));
    // A group, occasion or event type: its `name` is a label.
    const isLabel = 'group_type_id' in fields || 'event_type_id' in fields || 'event_type_name' in fields || ('month' in fields && 'day' in fields);
    return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, scrub(v, isLabel && k === 'name' ? '' : k)]));
  }
  if (typeof value !== 'string' && typeof value !== 'number') return value;
  if (value !== '' && TOKEN_KEY.test(key)) return 'REDACTED';
  if (ID_KEY.test(key)) return fakeId(value);
  if (MONEY_KEY.test(key)) return typeof value === 'number' ? 400 : '400';
  if (typeof value === 'number') return value > 1e9 && value < 1e10 ? FAKE_TIME : value;
  if (key.toLowerCase() in FAKE) return FAKE[key.toLowerCase()];
  return /^\d{10}$/.test(value) ? String(FAKE_TIME) : scrubText(value);
}
