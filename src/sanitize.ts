// The one place the "compact view" redaction rules live, so they can be stated
// once and unit-tested once (tests/sanitize.test.ts). Three jobs, applied at
// EVERY depth — including inside values that Ink stores as JSON-encoded strings
// (appsettings is full of them: calendar_reminder_config, drawer_shop_ui,
// legal_urls, …), which a top-level-only filter silently leaked:
//
//  1. drop fields whose NAME looks like a credential or an id-to-hide
//     (isSensitiveName), keeping ordinary catalog ids;
//  2. drop image/media URL string values (isMediaUrl);
//  3. parse a JSON-object/array stored as a string into structured data and
//     recurse into it, so 1 and 2 reach inside it too.
//
// A separate, smaller job (stripEnvelope) removes the transport envelope
// (thread_key always; result/success/message once success is true) from the
// top of a compact response. The client already turns success:false into a
// thrown error, so a compact body never carries a failure envelope.

/** Sentinel: "remove this value from its parent" (a dropped array element or key). */
const DROP = Symbol('drop');

// Catalog identifiers that must survive even though the name rule below would
// otherwise match them (they end in _id / contain nothing secret). Checked
// first, so "product_id" stays while "merchant_id" / "client_key" go.
const ALLOW_NAMES = new Set(
  [
    'id',
    'product_id',
    'category_id',
    'subproduct_id',
    'pid',
    'group_type_id',
    'event_type_id',
    'relationship_id',
    'order_id',
    'reference_id',
    'recipient_id',
    'contact_id',
    'occasion_id',
    'address_id',
    'brand_id',
    'template_id',
    'draft_id',
    'country_id',
    'state_id',
    'parent_id',
    'keyword',
    'keywords',
  ].map((s) => s.toLowerCase()),
);

const PAYMENT_NAMES = ['card_type', 'last_4'];

// Named fields Ink sends that are sensitive but do not match the pattern below
// (or that we want to be explicit about). Extend this, not the regex, for one-offs.
const DENY_NAMES = new Set(
  ['user_ids_that_can_refund_giftcards', 'kount_merchant_id', 'auto_login_hash', 'unique_code', 'user_unique_code', ...PAYMENT_NAMES].map((s) => s.toLowerCase()),
);

// A credential-shaped name: contains key/secret/token/merchant/password/jwt/hash,
// or ends in _id / _ids. Kept deliberately broad per the review ask; ALLOW_NAMES
// rescues the ordinary ids, DENY_NAMES adds the few this misses. jwt/hash catch
// the account credentials user/info returns (braze_jwt, auto_login_hash).
const SENSITIVE_NAME = /(key|secret|token|merchant|password|jwt|hash)/i;
const ID_SUFFIX = /_ids?$/i;

/** Whether a field NAME should be dropped from a compact (or app-settings) view. */
export function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase();
  if (ALLOW_NAMES.has(lower)) return false;
  if (DENY_NAMES.has(lower)) return true;
  return SENSITIVE_NAME.test(lower) || ID_SUFFIX.test(lower);
}

// Image/video file extensions that mark a URL as media regardless of host.
const MEDIA_EXT = /\.(jpe?g|png|gif|webp|svg|bmp|ico|heic|heif|tiff?|avif|mp4|m4v|mov|webm|mpe?g|avi)(?:[?#]|$)/i;

/**
 * Whether a string is an image/media URL to drop: an http(s) URL that either
 * ends in a media extension, or is served from a media host (a `cdn.` host, a
 * `preview-…` host, or a `content.` host). Matches at every depth.
 */
export function isMediaUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value)) return false;
  let host: string;
  try {
    host = new URL(value).host.toLowerCase();
  } catch {
    return false;
  }
  if (MEDIA_EXT.test(value)) return true;
  return host.includes('cdn.') || host.includes('preview-') || host.includes('content.');
}

/**
 * Parse a string that holds a JSON object or array into that structure, so the
 * sanitizer can recurse into it; `undefined` for anything else (an ordinary
 * string, a JSON scalar, malformed JSON), which is kept verbatim.
 */
function parseJsonContainer(value: string): object | undefined {
  const trimmed = value.trim();
  if (trimmed[0] !== '{' && trimmed[0] !== '[') return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    /* v8 ignore next -- a {/[-prefixed string that parses always yields an object/array */
    return parsed !== null && typeof parsed === 'object' ? (parsed as object) : undefined;
  } catch {
    return undefined;
  }
}

interface SanitizeOptions {
  /** Drop image/media URL strings (true for compact; false keeps them for a full app-settings view). */
  stripMedia: boolean;
}

function walk(value: unknown, opts: SanitizeOptions): unknown | typeof DROP {
  if (typeof value === 'string') {
    if (opts.stripMedia && isMediaUrl(value)) return DROP;
    const container = parseJsonContainer(value);
    return container === undefined ? value : walk(container, opts);
  }
  if (Array.isArray(value)) {
    return value.map((v) => walk(v, opts)).filter((v) => v !== DROP);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value)) {
      if (isSensitiveName(key)) continue;
      const w = walk(v, opts);
      if (w !== DROP) out[key] = w;
    }
    return out;
  }
  return value;
}

/**
 * Recursively redact a payload for compact view: drop sensitive-named fields and
 * image/media URLs at every depth, and turn JSON-encoded-string values into
 * structured data so the rules reach inside them. A top-level value that is
 * itself a media URL becomes `undefined`.
 */
export function sanitizeDeep(value: unknown): unknown {
  const result = walk(value, { stripMedia: true });
  return result === DROP ? undefined : result;
}

/**
 * Redact only sensitive-named fields (at every depth, inside JSON-string values
 * too), keeping media URLs and the envelope. Used for the FULL app-settings
 * view, which must never pass Ink's debug secret / SDK keys / staff IDs through
 * raw, but should otherwise stay faithful to the payload.
 */
export function redactSensitiveDeep(value: unknown): unknown {
  const result = walk(value, { stripMedia: false });
  /* v8 ignore next -- stripMedia:false never drops a top-level value */
  return result === DROP ? undefined : result;
}

/**
 * Drop only the payment fields and thread_key (at every depth, inside
 * JSON-string values too), for the FULL order views. Unlike
 * {@link redactSensitiveDeep} it keeps every id, and a JSON string stays a string.
 */
export function dropPaymentDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    const container = parseJsonContainer(value);
    if (container === undefined) return value;
    const kept = JSON.stringify(dropPaymentDeep(container));
    return kept === JSON.stringify(container) ? value : kept;
  }
  if (Array.isArray(value)) return value.map(dropPaymentDeep);
  if (value === null || typeof value !== 'object') return value;
  const isPaymentField = (key: string) => PAYMENT_NAMES.includes(key.toLowerCase());
  const drop = ['thread_key', ...PAYMENT_NAMES];
  // A payment's description repeats the card type and last four digits ("Visa - 0000").
  if (Object.keys(value).some(isPaymentField)) drop.push('description');
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !drop.includes(key.toLowerCase()))
      .map(([key, v]) => [key, dropPaymentDeep(v)]),
  );
}

// Transport-envelope fields: noise in a compact body. thread_key always goes;
// the success/result/message triplet goes only when it reports success, so a
// surprise failure envelope (should never reach here) is left visible.
const ENVELOPE_ALWAYS = ['thread_key'] as const;
const ENVELOPE_ON_SUCCESS = ['success', 'result', 'message'] as const;

/**
 * Remove the response envelope from the top of a compact body. The client has
 * already thrown on `success:false`, so a compact response is always a success;
 * this drops thread_key and the success/result/message triplet, keeping the
 * endpoint's own fields. Non-objects pass through untouched.
 */
export function stripEnvelope(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  const obj = value as Record<string, unknown>;
  const succeeded = obj.success === true || obj.result === 'ok';
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(obj)) {
    if ((ENVELOPE_ALWAYS as readonly string[]).includes(key)) continue;
    if (succeeded && (ENVELOPE_ON_SUCCESS as readonly string[]).includes(key)) continue;
    out[key] = v;
  }
  return out;
}
