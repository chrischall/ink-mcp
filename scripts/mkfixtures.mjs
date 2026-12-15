// Regenerate tests/fixtures/*.json from live Ink Cards reads, scrubbing PII.
//
//   npm run build && node --env-file=.env scripts/mkfixtures.mjs
//
// Fixtures are recorded real responses with every piece of personal data
// replaced by a fixed fake: emails, contact/recipient names and salutations,
// street addresses, cities, postal codes, phone numbers, the card message
// body, session/JWT/hash tokens, uids/uuids, and asset-preview image URLs
// (which can resolve to the account's real card photos). Group and occasion
// labels ("Family", "Christmas") are kept — they are not personal. Long
// strings are truncated and large arrays trimmed so fixtures stay small.
//
// The scrubber is deliberately aggressive and audited afterwards with grep;
// see the PR that introduced the account tools for the audit commands.
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { client } from '../dist/client.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');
mkdirSync(DIR, { recursive: true });

const FAKE = {
  email: 'user@example.com',
  name: 'Ada Lovelace',
  firstname: 'Ada',
  lastname: 'Lovelace',
  salutation: 'Ada',
  company: '',
  street1: '1 Example St',
  street2: '',
  city: 'Springfield',
  postalcode: '00000',
  formatted_address: '1 Example St, Springfield',
  formatted_address_name: 'Ada Lovelace',
  phone: '555-0100',
  message: 'Happy holidays from our family to yours!',
  custom_messages: '',
};
const PII_KEY = /^(email|name|firstname|lastname|salutation|company|street1|street2|city|postalcode|formatted_address|formatted_address_name|phone|message|custom_messages)$/i;
const TOKEN_KEY = /(session_key|auto_login_hash|braze_jwt|jwt|thread_key|unique_base_id|user_unique_code|event_hash)/i;
const ID_KEY = /(addressbook_id|order_id|reference_id|message_photo_id|print_id|user_id|^id$)/i;
const MAX_STR = 140;

const VALUE_SCRUB = [
  [/https?:\/\/[^\s"]*(?:freeprints|preview|cdn|content|asset)[^\s"]*/gi, 'https://preview.example.com/card.png'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'user@example.com'],
  [/\b[A-Z0-9]{52}\b/g, 'UID'.padEnd(52, 'X')],
  [/\b[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\b/gi, '00000000-0000-0000-0000-000000000000'],
  [/\b\+?1?[-.\s(]*\d{3}[-.\s)]*\d{3}[-.\s]*\d{4}\b/g, '555-0100'],
];

let idc = 1000;
function scrub(v, key) {
  if (typeof v === 'string') {
    if (key && PII_KEY.test(key)) return FAKE[key.toLowerCase()] ?? 'redacted';
    if (key && TOKEN_KEY.test(key)) return v ? 'REDACTED' : v;
    let s = v;
    for (const [re, rep] of VALUE_SCRUB) s = s.replace(re, rep);
    if (s.length > MAX_STR) s = s.slice(0, 48).replace(/[0-9a-f]{16,}/gi, 'HASH') + '…';
    return s;
  }
  if (Array.isArray(v)) return v.map((x) => scrub(x, key));
  if (v && typeof v === 'object') {
    const o = {};
    // A group / occasion / event-type object: its `name` is a label, not PII.
    const isLabel = 'group_type_id' in v || 'event_type_id' in v || 'event_type_name' in v || ('month' in v && 'day' in v);
    for (const [k, val] of Object.entries(v)) {
      if (isLabel && k === 'name') {
        o[k] = scrub(val, '_label');
        continue;
      }
      if (ID_KEY.test(k) && (typeof val === 'string' || typeof val === 'number')) {
        o[k] = typeof val === 'number' ? ++idc : String(++idc);
      } else o[k] = scrub(val, k);
    }
    return o;
  }
  return v;
}

function trim(data, path, n) {
  const parent = path.slice(0, -1).reduce((o, k) => (o ? o[k] : undefined), data);
  const last = path[path.length - 1];
  if (parent && Array.isArray(parent[last])) parent[last] = parent[last].slice(0, n);
}

async function cap(file, path, params, trims = []) {
  const data = await client.post(path, params);
  const scrubbed = scrub(data);
  for (const [p, n] of trims) trim(scrubbed, p, n);
  writeFileSync(join(DIR, `${file}.json`), JSON.stringify(scrubbed, null, 1));
  console.log('wrote', file);
}

await cap('user_info', '/user/info', {});
await cap('order_list', '/order/list', {}, [[['orders'], 2]]);
{
  const data = await client.post('/addressbook/read');
  const recips = data.recipients || [];
  const score = (r) => (r.events?.length ? 2 : 0) + (r.groups?.length ? 1 : 0);
  data.recipients = [...recips].sort((a, b) => score(b) - score(a)).slice(0, 5);
  data.relationships = (data.relationships || []).slice(0, 5);
  writeFileSync(join(DIR, 'addressbook_read.json'), JSON.stringify(scrub(data), null, 1));
  console.log('wrote addressbook_read');
}
await cap('event_type_list', '/event_type/list', {});
await cap('countries', '/countries', {}, [[['countries'], 3]]);
await cap('product_list', '/product/list', { category_id: 3 }, [[['products'], 3]]);
await cap('giftcard_brands', '/giftcard/brands', {}, [[['data'], 3]]);
console.log('done');
