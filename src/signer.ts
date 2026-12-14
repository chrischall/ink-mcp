// Ink Cards request signer (build 8214 / v70.19.2). Produces the three headers
// the Ink Cards API requires on EVERY request, including /user/login:
//
//   sign-timestamp = String(Date.now())                    // 13-digit epoch ms
//   sign   = HMAC_SHA256( keySign, `app=${app}uid=${uid}timestamp=${ts}` )
//            # path- and body-INDEPENDENT; only app/uid/timestamp matter.
//   signv2 = HMAC_SHA256( keyV2, canonicalQuery )
//            # query values URL-DECODED, sorted by KEY, k+v concatenated, no
//            # separators. POSTs send an EMPTY query -> message "" -> constant.
//
// Both are hex UPPERCASE. The keys come from INK_SIGN_KEY / INK_SIGNV2_KEY and
// are never in this repo. Re-verify on an app update: they may rotate.
import { createHmac } from 'node:crypto';
import { McpToolError } from '@chrischall/mcp-utils';

// Key lengths for build 8214. A same-length rotation slips past this check but
// still fails the first live call.
const EXPECTED_SIGN_KEY_LEN = 20;
const EXPECTED_SIGNV2_KEY_LEN = 40;

/** The request signer has no usable keys. Never carries a key value. */
export class SignerKeyError extends McpToolError {
  constructor(message: string, hint: string) {
    super(message, { kind: 'unknown', hint });
    this.name = 'SignerKeyError';
  }
}

function assertKeyLength(envVar: string, key: string, want: number): void {
  if (key.length === want) return;
  throw new SignerKeyError(
    `ink-mcp: ${envVar} is ${key.length} chars, expected ${want} (build 8214).`,
    `Check that ${envVar} was copied whole. In a .env file put it in single quotes: an unquoted # cuts the value short.`,
  );
}

function hmacUpper(key: string, msg: string): string {
  return createHmac('sha256', Buffer.from(key, 'utf8'))
    .update(Buffer.from(msg, 'utf8'))
    .digest('hex')
    .toUpperCase();
}

/** A (key, value) query pair, or a dict, or a raw query string. */
export type QueryInput = string | Record<string, string> | ReadonlyArray<readonly [string, string]>;

/**
 * Canonicalize a query the way `signv2` expects: URL-DECODE each value, sort
 * the pairs by key, then concatenate `key + value` with NO separators. An empty
 * or absent query canonicalizes to the empty string (the POST case).
 */
export function canonicalQuery(query?: QueryInput): string {
  let pairs: Array<[string, string]>;
  if (query === undefined) {
    pairs = [];
  } else if (typeof query === 'string') {
    pairs = [...new URLSearchParams(query).entries()];
  } else if (Array.isArray(query)) {
    pairs = (query as ReadonlyArray<readonly [string, string]>).map(([k, v]) => [String(k), String(v)]);
  } else {
    pairs = Object.entries(query as Record<string, string>).map(([k, v]) => [k, String(v)]);
  }
  // URLSearchParams already decodes; decode again only for the non-string
  // inputs, which carry raw (possibly percent-encoded) values like the app's.
  const decoded: Array<[string, string]> =
    typeof query === 'string'
      ? pairs
      : pairs.map(([k, v]) => [k, safeDecode(v)]);
  // Sort by key, then value — matching the recovered Python reference's
  // `sorted(pairs)` tuple ordering (identical to key-only sort when keys are
  // unique, which they are in every observed query).
  decoded.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return decoded.map(([k, v]) => k + v).join('');
}

// Decode one query value for the NON-string canonicalQuery overloads (object /
// array inputs that carry raw, possibly percent-encoded values). "+" is decoded
// to a space (unquote_plus semantics). In practice the app encodes a space as
// "%20" and a literal "+" as "%2B", so a bare "+" never appears in a real query
// and the two Python unquote variants would agree on all app data.
function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v.replace(/\+/g, ' '));
  } catch {
    // A malformed %-sequence is passed through unchanged, as both Python's
    // urllib.parse.unquote and unquote_plus leave an invalid escape as-is.
    return v;
  }
}

export interface SignedHeaders {
  sign: string;
  signv2: string;
  'sign-timestamp': string;
}

export class Signer {
  private constructor(
    readonly keySign: string,
    readonly keyV2: string,
  ) {}

  /** Build a Signer, failing loudly if a key does not have build 8214's length. */
  static fromKeys(keySign: string, keyV2: string): Signer {
    assertKeyLength('INK_SIGN_KEY', keySign, EXPECTED_SIGN_KEY_LEN);
    assertKeyLength('INK_SIGNV2_KEY', keyV2, EXPECTED_SIGNV2_KEY_LEN);
    return new Signer(keySign, keyV2);
  }

  /** The `sign` header: HMAC over `app=..uid=..timestamp=..` (timestamp-only). */
  sign(app: string, uid: string, timestampMs: string): string {
    return hmacUpper(this.keySign, `app=${app}uid=${uid}timestamp=${timestampMs}`);
  }

  /** The `signv2` header: HMAC over the canonical query (empty for POSTs). */
  signv2(query?: QueryInput): string {
    return hmacUpper(this.keyV2, canonicalQuery(query));
  }

  /** All three headers for one request. `timestampMs` defaults to now. */
  headers(app: string, uid: string, query?: QueryInput, timestampMs?: string): SignedHeaders {
    const ts = timestampMs ?? String(Date.now());
    return {
      sign: this.sign(app, uid, ts),
      signv2: this.signv2(query),
      'sign-timestamp': ts,
    };
  }
}
