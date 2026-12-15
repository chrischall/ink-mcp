// What one client has already read from Ink while making a card, so that the
// preview, the confirmation and the confirmed call do not each ask for it again.
//
// Only answers that stay true go here. The cart, the saved signatures and the
// address book are read again every time, because a re-read is how the tools
// know what is there, and so is the drawing of every side before `POST /cart`.
import { createResponseCache, withAmbientCancellation } from '@chrischall/mcp-utils';
import { createHash } from 'node:crypto';
import type { PlacedPhoto, TemplatesReply, TextRender } from './card-design.js';
import type { InkClient } from './client.js';

/** How long a design is used before it is read again. Previews need its `design_id`, and Ink may retire one. */
export const DESIGN_LIFETIME_MS = 5 * 60 * 1000;

type PhotoSize = Omit<PlacedPhoto, 'id'>;

/** A bounded cache. Concurrent reads share one request, and a failed read is not kept. */
function reads<V>(lifetimeMs: number, maxEntries: number) {
  const cache = createResponseCache<V>({ ttlMs: { dynamic: lifetimeMs }, maxEntries });
  return {
    /** `key` is everything the answer depends on. Hashed, as it can be a whole design with its message. */
    read: (key: unknown, load: () => Promise<V>): Promise<V> =>
      // With the signal, one caller giving up does not fail another that shares its request.
      cache.fetchThrough(createHash('sha256').update(JSON.stringify(key)).digest('hex'), load, 'dynamic', {
        signal: withAmbientCancellation(undefined),
      }),
    clear: () => cache.clear(),
  };
}

function createCardCache() {
  return {
    /** Card names by id, for each category. */
    names: reads<Map<string, string>>(DESIGN_LIFETIME_MS, 20),
    designs: reads<TemplatesReply>(DESIGN_LIFETIME_MS, 20),
    /** Rendered messages, by request body. */
    texts: reads<TextRender>(DESIGN_LIFETIME_MS, 20),
    /** Whether Ink cuts off some front text, by the two request bodies compared. */
    frontChecks: reads<boolean>(DESIGN_LIFETIME_MS, 100),
    /** By photo id. A photo never changes, so neither does its size. */
    photoSizes: reads<PhotoSize>(Infinity, 500),
  };
}

const caches = new WeakMap<InkClient, ReturnType<typeof createCardCache>>();

export function cardCache(client: InkClient): ReturnType<typeof createCardCache> {
  let cache = caches.get(client);
  if (!cache) caches.set(client, (cache = createCardCache()));
  return cache;
}
