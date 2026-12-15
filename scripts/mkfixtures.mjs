// Regenerate tests/fixtures/*.json from live Ink Cards reads, scrubbing PII.
//
//   npm run build && node --env-file=.env scripts/mkfixtures.mjs
//
// Fixtures are recorded real responses with the personal data replaced by fixed
// fakes: see tests/_scrub.ts for what that covers, and tests/fixtures.test.ts for
// the check that the saved files stay clean. Read a new fixture before committing
// it: the scrubber only knows the field names it has been told about.
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { client } from '../dist/client.js';
import { scrub } from '../tests/_scrub.ts';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');
mkdirSync(DIR, { recursive: true });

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
