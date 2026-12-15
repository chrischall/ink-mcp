import {
  McpToolError,
  RequestTimeoutError,
  ResponseTooLargeError,
  assertAllowedUrl,
  assertNotEdgeBlocked,
  describeTransportFailure,
  fetchBounded,
  loadDotenvSafely,
  parseJsonBody,
  redactValues,
  truncateErrorMessage,
} from '@chrischall/mcp-utils';
import type { SyncStatePersistence } from '@chrischall/mcp-utils/session';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Signer, type SignedHeaders } from './signer.js';
import {
  APP,
  APP_VERSION,
  BASE_URL,
  DEFAULT_OSVERSION,
  LOGIN_FROM,
  LOGIN_IS_APP,
  LOGIN_PLATFORM,
  IMAGE_HOSTS,
  baseParams,
  assertInkUrl,
  VERSION_NUMBER,
  type InkCredential,
} from './protocol.js';
import {
  getLoginCredentials,
  getStoredCredential,
  getSignerKeys,
  getRequestTimeoutMs,
  hasCredential,
  withRequestParams,
  noCredentialError,
  isDebugLog,
} from './config.js';
import { createSessionCache, reportCacheWriteFailure, type MintedPrincipal } from './session-cache.js';

// Load .env for local dev; silently skip if dotenv is unavailable (e.g. a
// bundled deployment). The try/catch also guards a runtime where
// `import.meta.url` is undefined.
try {
  const dir = dirname(fileURLToPath(import.meta.url));
  await loadDotenvSafely({ path: join(dir, '..', '.env') });
} catch {
  /* v8 ignore next -- only reached in a non-Node runtime: no .env to load */
}

/** A structured Ink Cards API failure (HTTP error, or an envelope `success:false`). */
export class InkApiError extends McpToolError {
  constructor(
    override readonly status: number,
    readonly method: string,
    readonly path: string,
    message: string,
  ) {
    super(message, { status, kind: 'http' });
    this.name = 'InkApiError';
  }
}

/**
 * `/user/login` REFUSED the sign-in (an explicit `success:false`, or a 401/403
 * from Ink itself) — distinct from a failure that never judged the credential
 * (a timeout, an unreachable host, an edge block, a 5xx, a `/hello` hiccup). A
 * typed marker rather than message string-matching, so {@link InkClient} can
 * remember ONLY a refusal: resending a wrong password risks locking the account.
 */
export class LoginRejectedError extends McpToolError {
  constructor(message: string) {
    super(message, {
      kind: 'credential_rejected',
      hint:
        'If the email or password is wrong, fix INK_EMAIL / INK_PASSWORD and restart the server. ' +
        'The same pair is not sent again until then, because repeated attempts risk locking your ' +
        'Ink Cards account.',
    });
    this.name = 'LoginRejectedError';
  }
}

/** Non-secret facts a healthcheck may report about the configured credential. */
export interface CredentialStatus {
  source: 'env';
  detail: Record<string, unknown>;
}

// Scrub known secret values from a string before it reaches a debug log or an
// error message. A value appears raw, JSON-escaped (the POST body: a password
// with a quote in it) or percent-encoded (the GET query), and each form it was
// not scrubbed in has leaked once, so all three are covered. The sign/signv2
// headers are never logged.
function encodeQueryValue(value: string): string {
  return encodeQuery({ v: value }).slice('v='.length);
}

function scrub(pairs: ReadonlyArray<readonly [string | undefined, string]>, text: string): string {
  let out = text;
  for (const [value, label] of pairs) {
    if (!value) continue;
    out = redactValues(out, [value, encodeQueryValue(value)], { placeholder: label });
  }
  return out;
}

// URLSearchParams encodes a space as "+"; the app sends "%20". Emit "%20" so the
// wire matches the app byte-for-byte instead of relying on the server to decode
// "+" as a space. The SIGNED value is unchanged: canonicalQuery parses via
// URLSearchParams, which decodes "%20" and "+" to the same space.
function encodeQuery(params: Record<string, string>): string {
  return new URLSearchParams(params).toString().replace(/\+/g, '%20');
}

// A photo can be 25 MB, so an upload gets this many times the request timeout.
const UPLOAD_TIMEOUT_FACTOR = 4;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
// The largest known reply, /category/list, is under 1 MiB.
const MAX_REPLY_MIB = 16;

const REDACT_FIELDS: ReadonlyArray<[keyof InkCredential, string]> = [
  ['sessionKey', '<session_key>'],
  ['deviceId', '<device_id>'],
  ['uid', '<uid>'],
  ['uxKey', '<ux_key>'],
  ['ampDeviceId', '<amp_device_id>'],
  ['specialCodes', '<special_codes>'],
];

function credPairs(cred: InkCredential): ReadonlyArray<readonly [string | undefined, string]> {
  return REDACT_FIELDS.map(([field, label]) => [cred[field], label] as const);
}

function buildSigner(): Signer {
  const { keySign, keyV2 } = getSignerKeys();
  return Signer.fromKeys(keySign, keyV2);
}

export class InkClient {
  // Built on first authenticated use, not at module load, so the server still
  // boots and answers tools/list without signing keys and the first real call
  // reports what is missing.
  private signer: Signer | undefined;

  // The resolved principal (uid + device_id) for this process. Cached after the
  // first resolution so a minted session is reused rather than re-minted on
  // every call. Dropped only when a session restored from disk turns out to be
  // dead (see `withSession`): a freshly minted or operator-supplied one that is
  // rejected is an answer, not something another sign-in would fix.
  private cred: InkCredential | undefined;

  // The credential loaded from the session cache, if that is where it came from,
  // and the cache to clear if it is rejected. `restored` is never unset: a
  // concurrent call that was still using it must also learn to replay.
  private restored: InkCredential | undefined;
  private cache: SyncStatePersistence<MintedPrincipal> | null = null;
  private restoredRejected = false;

  // The in-flight resolution, shared by every caller that arrives before it
  // settles. Without this, two requests racing before the first mint finishes
  // would each run /hello + /user/login and leave an orphaned device session —
  // the very thing this flow avoids. Cleared in a `finally` so a FAILED mint
  // lets the next call retry (a success is already cached in `this.cred`).
  private resolving: Promise<InkCredential> | undefined;

  // Sign-ins /user/login refused, keyed by a digest of the email + password, so
  // the same pair is never sent twice in one process. It lives in `login` and
  // not in the env route, because the ink_login tool calls `login` directly.
  // A corrected pair is a different key and goes through. Only a refusal
  // (LoginRejectedError) is remembered; anything else stays retryable.
  private readonly refused = new Map<string, LoginRejectedError>();
  // Sign-ins in progress, by the same key: overlapping ones share one request, so
  // a wrong password is not sent again before its refusal is known.
  private readonly signingIn = new Map<string, Promise<MintedPrincipal>>();

  private getSigner(): Signer {
    return (this.signer ??= buildSigner());
  }

  /**
   * Resolve the principal every authenticated request signs with:
   *  1. a STORED principal (INK_PRINCIPAL, or INK_UID + INK_DEVICE_ID), else
   *  2. INK_EMAIL + INK_PASSWORD: the session cached by an earlier run, or one
   *     MINTED now via {@link login} and then cached, else
   *  3. throw a NoCredentialError that names both routes.
   * Cached for the process after the first resolution; concurrent first callers
   * share one in-flight promise, so `login()` runs at most once. A refused
   * sign-in is remembered by `login` itself (see {@link refused}).
   */
  private async resolveCredential(): Promise<InkCredential> {
    if (this.cred) return this.cred;
    this.resolving ??= this.doResolveCredential().finally(() => {
      this.resolving = undefined;
    });
    return this.resolving;
  }

  private async doResolveCredential(): Promise<InkCredential> {
    const stored = getStoredCredential();
    if (stored) return (this.cred = stored);
    const login = getLoginCredentials();
    if (!login) throw noCredentialError();

    this.cache = createSessionCache(login.email);
    const cached = this.restoredRejected ? null : this.cache?.load();
    if (cached) {
      return (this.restored = this.cred = withRequestParams({ uid: cached.uid, deviceId: cached.device_id }));
    }
    const minted = await this.login(login.email, login.password);
    try {
      this.cache?.save(minted);
    } catch (err) {
      reportCacheWriteFailure(err);
    }
    return (this.cred = withRequestParams({ uid: minted.uid, deviceId: minted.device_id }));
  }

  /**
   * Run one authenticated call. If Ink rejects a session that was RESTORED from
   * disk, discard it, sign in once, and replay the call. That is safe for a
   * write too: the first attempt was refused, so it changed nothing. At most one
   * replacement per process: the new session is not `restored`, so its own
   * rejection is reported rather than looped on.
   */
  private async withSession<T>(run: (cred: InkCredential) => Promise<T>): Promise<T> {
    const cred = await this.resolveCredential();
    try {
      return await run(cred);
    } catch (err) {
      if (cred !== this.restored || !isSessionRejection(err)) throw err;
      if (this.cred === cred && !(await this.sessionIsDead(cred, err))) throw err;
      // Re-checked after the await: a concurrent call may have replaced it meanwhile.
      if (this.cred === cred) {
        this.cred = undefined;
        this.restoredRejected = true;
        this.cache!.clear(); // best-effort; `restoredRejected` stops a reload either way
      }
      return run(await this.resolveCredential());
    }
  }

  /**
   * Whether `err` means the session itself is dead. A 401/403 says so. A 200
   * envelope refusal may only be about that one call (a missing item, a bad
   * parameter), so ask `/hello`; unless it says the session is not signed in,
   * the session is kept, because replacing it registers another device.
   */
  private async sessionIsDead(cred: InkCredential, err: InkApiError): Promise<boolean> {
    if (err.status !== 200) return true;
    try {
      await this.assertSignedIn(cred);
      return false;
    } catch (probeErr) {
      return isSessionRejection(probeErr);
    }
  }

  /**
   * Ask `/hello` whether `cred` is signed in. It answers `success:true` to any
   * uid at all, even an invented one, so success proves nothing: only
   * `is_authenticated` does. Reported as a 401, which is what it amounts to.
   */
  private async assertSignedIn(cred: InkCredential): Promise<void> {
    const hello = await this.send<{ is_authenticated?: unknown } | null>(
      'POST',
      '/hello',
      this.getSigner().headers(APP, cred.uid),
      baseParams(cred, 'true'),
      credPairs(cred),
    );
    if (hello?.is_authenticated === false) {
      throw new InkApiError(401, 'POST', '/hello', 'Ink Cards says this session is not signed in.');
    }
  }

  /** Resolves when the session is signed in; a dead one restored from disk is replaced first. */
  async checkSession(): Promise<void> {
    return this.withSession((cred) => this.assertSignedIn(cred));
  }

  /** A signed GET: base + endpoint params go in the query, signed by `signv2`. */
  async get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    return this.query('GET', path, params);
  }

  /** A signed DELETE, built exactly like a GET. */
  async delete<T>(path: string, params: Record<string, string>): Promise<T> {
    return this.query('DELETE', path, params);
  }

  private async query<T>(method: 'GET' | 'DELETE', path: string, params: Record<string, string>): Promise<T> {
    return this.withSession((cred) => {
      const all = { ...baseParams(cred, '1'), ...params };
      const query = encodeQuery(all);
      const headers = this.getSigner().headers(APP, cred.uid, query);
      return this.send<T>(method, `${path}?${query}`, headers, undefined, credPairs(cred));
    });
  }

  /** A signed POST: base + endpoint params go in the JSON body; query is empty. */
  async post<T>(path: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.withSession((cred) => {
      const body = { ...baseParams(cred, 'true'), ...params };
      // Empty query → signv2 signs "" (the install-constant POST value). The body
      // itself is signed by nothing (recovered scheme, FINDINGS §3).
      const headers = this.getSigner().headers(APP, cred.uid);
      return this.send<T>('POST', path, headers, body, credPairs(cred));
    });
  }

  /**
   * Upload a photo the way the app does: multipart, with one query parameter
   * that is signed like a GET's. `sha256` is of exactly these bytes.
   */
  async uploadPhoto(photo: { bytes: Uint8Array; fileName: string; mimeType: string; sha256: string }): Promise<string> {
    const reply = await this.withSession((cred) => {
      const query = encodeQuery({ sy_upload_identify: randomUUID().toUpperCase() });
      const form = new FormData();
      for (const [key, value] of Object.entries(baseParams(cred, 'true'))) form.set(key, value);
      form.set('photo_hash', photo.sha256);
      form.set('source', 'Local');
      form.set('profile', '0');
      form.set('photo', new Blob([new Uint8Array(photo.bytes)], { type: photo.mimeType }), photo.fileName);
      const headers = this.getSigner().headers(APP, cred.uid, query);
      return this.send<{ id?: unknown } | null>('POST', `/photo?${query}`, headers, form, credPairs(cred), {
        timeoutFactor: UPLOAD_TIMEOUT_FACTOR,
      });
    });
    if (!reply?.id) throw new McpToolError('ink-mcp: Ink took the photo but returned no id for it.', { hint: 'Try again.' });
    return String(reply.id);
  }

  /** Download a card preview or an uploaded photo. Only from Ink's image hosts, and sent no credentials. */
  async downloadImage(url: string): Promise<Buffer> {
    assertAllowedUrl(url, { allowHosts: IMAGE_HOSTS });
    const { ok, status, body } = await fetchBounded(
      url,
      { redirect: 'error' },
      { read: 'bytes', maxBytes: MAX_IMAGE_BYTES, timeoutMs: getRequestTimeoutMs(), service: 'Ink Cards images' },
    );
    if (!ok) throw new McpToolError(`ink-mcp: could not download a picture from Ink (HTTP ${status}).`, { hint: 'Try again.' });
    return Buffer.from(body);
  }

  /**
   * Onboard with EMAIL + PASSWORD, minting the stored auth material:
   *
   *  1. generate `device_id` — an uppercase UUID;
   *  2. POST `/hello` (uid empty) to get the provisional device `uid`;
   *  3. POST `/user/login` with uid + device_id + email + password; an explicit
   *     refusal throws LoginRejectedError and the same pair is never resent;
   *  4. return `{ uid, device_id }` and DISCARD the password.
   *
   * Each request is signed with the same `Signer` the rest of the client uses —
   * `/hello` signs over an empty uid, `/user/login` over the uid `/hello`
   * returned. The password is redacted from every debug log and never stored.
   */
  async login(email: string, password: string): Promise<MintedPrincipal> {
    const pairKey = createHash('sha256')
      .update(`${email.trim().toLowerCase()}\0${password}`)
      .digest('hex');
    const refusedBefore = this.refused.get(pairKey);
    if (refusedBefore) throw refusedBefore;

    let signIn = this.signingIn.get(pairKey);
    if (!signIn) {
      signIn = this.mint(email, password, pairKey).finally(() => this.signingIn.delete(pairKey));
      this.signingIn.set(pairKey, signIn);
    }
    return signIn;
  }

  private async mint(email: string, password: string, pairKey: string): Promise<MintedPrincipal> {
    const deviceId = randomUUID().toUpperCase();
    // Secrets to scrub from any debug log of the login requests — the password
    // and email above all, plus the ids that make up the minted session.
    const pairs: ReadonlyArray<readonly [string | undefined, string]> = [
      [password, '<password>'],
      [email, '<email>'],
      [deviceId, '<device_id>'],
    ];

    const helloBody = {
      app: APP,
      appversion: APP_VERSION,
      platform: LOGIN_PLATFORM,
      osversion: withRequestParams({ uid: '', deviceId }).osversion ?? DEFAULT_OSVERSION,
      is_app: LOGIN_IS_APP,
      device_id: deviceId,
      uid: '',
    };
    const hello = await this.send<{ uid?: unknown; success?: unknown; message?: unknown }>(
      'POST',
      '/hello',
      this.getSigner().headers(APP, ''),
      helloBody,
      pairs,
      { assertOk: false },
    );
    const uid = typeof hello?.uid === 'string' ? hello.uid : '';
    if (!uid || hello?.success === false) {
      throw new Error(
        'ink-mcp: Ink Cards /hello did not return a device uid — the onboarding handshake failed. ' +
          'Try again; if it persists the app build may have changed (signer pinned to build 8214).',
      );
    }

    const loginBody = { ...helloBody, uid, email, password, login_from: LOGIN_FROM };
    const loginPairs: ReadonlyArray<readonly [string | undefined, string]> = [...pairs, [uid, '<uid>']];
    let resp: { success?: unknown } | null;
    try {
      resp = await this.send('POST', '/user/login', this.getSigner().headers(APP, uid), loginBody, loginPairs, {
        assertOk: false,
      });
      // `success:true` alone decides a sign-in; only without it does `result` count.
      if (resp?.success !== true) assertEnvelopeOk(resp, 'POST', '/user/login', loginPairs);
    } catch (err) {
      if (!isSessionRejection(err)) throw err;
      const rejected = new LoginRejectedError(`ink-mcp: Ink Cards login failed. ${err.message}`);
      this.refused.set(pairKey, rejected);
      throw rejected;
    }
    if (resp?.success !== true) {
      throw new McpToolError(
        'ink-mcp: Ink Cards /user/login answered without saying whether the sign-in worked.',
        { kind: 'unknown', hint: 'The credential was not judged; try again.' },
      );
    }
    return { uid, device_id: deviceId };
  }

  /**
   * The credential's source and non-secret build facts, for the healthcheck.
   * It checks that SOMETHING is configured (a stored principal or email +
   * password to mint one) and that the signer loads, without making a network
   * call — the probe (`POST /hello`) exercises the actual mint/auth. Never
   * returns a credential value.
   */
  credentialStatus(): CredentialStatus {
    if (!hasCredential()) throw noCredentialError();
    const signer = this.getSigner(); // throws if a signing key is missing or wrong
    return {
      source: 'env',
      detail: {
        app_build: VERSION_NUMBER,
        signer_key_lengths: { sign: signer.keySign.length, signv2: signer.keyV2.length },
      },
    };
  }

  private async send<T>(
    method: 'GET' | 'POST' | 'DELETE',
    pathAndQuery: string,
    signed: SignedHeaders,
    body: unknown,
    redactPairs: ReadonlyArray<readonly [string | undefined, string]>,
    opts: { assertOk?: boolean; timeoutFactor?: number } = {},
  ): Promise<T> {
    const url = `${BASE_URL}${pathAndQuery}`;
    assertInkUrl(url); // egress allowlist, before anything is announced or sent
    const headers: Record<string, string> = { ...signed, Accept: 'application/json' };
    // fetch writes a form's own Content-Type, because it has to carry the boundary.
    const payload = body === undefined || body instanceof FormData ? body : JSON.stringify(body);
    if (typeof payload === 'string') headers['Content-Type'] = 'application/json';

    const debug = isDebugLog();
    if (debug) {
      console.error(`[ink-debug] → ${method} ${scrub(redactPairs, url)}`);
      if (typeof payload === 'string') console.error(`[ink-debug]   body: ${scrub(redactPairs, payload)}`);
    }

    const timeoutMs = getRequestTimeoutMs() * (opts.timeoutFactor ?? 1);
    const endpoint = pathAndQuery.split('?')[0]!;
    const where = { service: 'Ink Cards', method, path: endpoint };
    try {
      const { res: response, body: text } = await fetchBounded(
        url,
        {
          method,
          headers,
          redirect: 'manual', // a 3xx is an error: following it would send the body and credentials on
          ...(payload !== undefined ? { body: payload } : {}),
        },
        { maxBytes: MAX_REPLY_MIB * 1024 * 1024, timeoutMs },
      );
      if (debug) {
        console.error(`[ink-debug] ← ${response.status} ${response.statusText}`);
      }
      if (!response.ok) {
        // A CDN refusal never reached Ink, so it must not read as a rejected credential.
        assertNotEdgeBlocked({ status: response.status, headers: response.headers, body: text }, where);
        throw new InkApiError(
          response.status,
          method,
          endpoint,
          `Ink Cards API error: ${response.status} ${response.statusText}` +
            (text ? ` — ${upstreamText(redactPairs, text)}` : ''),
        );
      }
      const json = parseJsonBody(text, { ...where, status: response.status, headers: response.headers }) ?? null;
      // The onboarding calls (`assertOk:false`) judge their own answer in `login`.
      // Everything else asserts the envelope here.
      if (opts.assertOk !== false) assertEnvelopeOk(json, method, endpoint, redactPairs);
      return json as T;
    } catch (err) {
      if (err instanceof RequestTimeoutError) {
        throw new McpToolError(`Ink Cards API request timed out after ${timeoutMs}ms: ${method} ${endpoint}`, {
          kind: 'timeout',
          hint: 'Try again, or raise INK_REQUEST_TIMEOUT_MS.',
        });
      }
      if (err instanceof ResponseTooLargeError) {
        throw new McpToolError(`Ink Cards API reply to ${method} ${endpoint} is larger than the ${MAX_REPLY_MIB} MiB limit.`, {
          kind: 'too_large',
          hint: 'The reply was not read. A change may still have been made, so check before trying it again.',
        });
      }
      throw describeTransportFailure(err, url, 'Ink Cards') ?? err;
    }
  }
}

/**
 * The response envelope reports failure as HTTP 200 with `success:false` (or a
 * `result` other than "ok"), so status alone is not enough — this is the check
 * the handoff calls out (ENDPOINTS: "check success/result, not just status").
 */
function assertEnvelopeOk(
  json: unknown,
  method: string,
  path: string,
  redactPairs: ReadonlyArray<readonly [string | undefined, string]>,
): void {
  if (json === null || typeof json !== 'object') return;
  const env = json as { success?: unknown; result?: unknown; message?: unknown };
  const failed = env.success === false || (typeof env.result === 'string' && env.result !== 'ok');
  if (failed) {
    const msg =
      typeof env.message === 'string' && env.message
        ? upstreamText(redactPairs, env.message)
        : 'request not successful';
    throw new InkApiError(200, method, path, `Ink Cards API refused ${method} ${path}: ${msg}`);
  }
}

/**
 * Whether Ink itself refused the credential: a 401/403, or the HTTP-200 envelope
 * refusal (an InkApiError with status 200). An edge block is not an InkApiError,
 * and a 5xx judges nothing.
 */
export function isSessionRejection(err: unknown): err is InkApiError {
  return err instanceof InkApiError && [200, 401, 403].includes(err.status);
}

/** Upstream text made safe for an error message: one line, credentials scrubbed, capped. */
function upstreamText(
  pairs: ReadonlyArray<readonly [string | undefined, string]>,
  text: string,
): string {
  return truncateErrorMessage(scrub(pairs, text).replace(/\s+/g, ' ').trim());
}

export const client = new InkClient();
