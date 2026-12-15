import { homedir } from 'node:os';
import { join } from 'node:path';
import { McpToolError, readEnvVar, requireEnvVar, parseBoolEnv, readIntEnv } from '@chrischall/mcp-utils';
import { SignerKeyError } from './signer.js';
import type { InkCredential } from './protocol.js';

/**
 * The HMAC signing keys, from INK_SIGN_KEY / INK_SIGNV2_KEY. They are the same
 * for every caller, so a hosted install has the operator set them once. Throws
 * naming what is missing, and never echoes a key.
 */
export function getSignerKeys(): { keySign: string; keyV2: string } {
  return { keySign: requireSignerKey('INK_SIGN_KEY'), keyV2: requireSignerKey('INK_SIGNV2_KEY') };
}

// Typed, so the healthcheck reports it as it is and not as a missing credential.
function requireSignerKey(name: string): string {
  try {
    return requireEnvVar(name);
  } catch {
    throw new SignerKeyError(
      `ink-mcp: ${name} is missing. Every Ink Cards request has to be signed.`,
      'Set both INK_SIGN_KEY and INK_SIGNV2_KEY. This server does not include them.',
    );
  }
}

/** Raised when an authenticated call is made with no (or incomplete) credential. */
export class NoCredentialError extends McpToolError {
  constructor(message: string) {
    super(message, { kind: 'no_credential' });
    this.name = 'NoCredentialError';
  }
}

/** True when `isNoCredential` should classify a thrown error as "nothing configured". */
export function isNoCredentialError(e: unknown): e is NoCredentialError {
  return e instanceof NoCredentialError;
}

/** Email + password collected to MINT a session; never persisted as the principal. */
export interface LoginCredentials {
  email: string;
  password: string;
}

/** The optional request params (INK_OSVERSION and so on), for any principal. */
export function withRequestParams(cred: InkCredential): InkCredential {
  const uxKey = readEnvVar('INK_UX_KEY');
  const ampDeviceId = readEnvVar('INK_AMP_DEVICE_ID');
  const osversion = readEnvVar('INK_OSVERSION');
  const deviceType = readEnvVar('INK_DEVICE_TYPE');
  const specialCodes = readEnvVar('INK_SPECIAL_CODES');
  if (uxKey !== undefined) cred.uxKey = uxKey;
  if (ampDeviceId !== undefined) cred.ampDeviceId = ampDeviceId;
  if (osversion !== undefined) cred.osversion = osversion;
  if (deviceType !== undefined) cred.deviceType = deviceType;
  if (specialCodes !== undefined) cred.specialCodes = specialCodes;
  return cred;
}

// A stored principal may also carry INK_SESSION_KEY, a captured legacy session.
// It belongs to that principal, so a session minted from an email never gets it.
function withStoredParams(cred: InkCredential): InkCredential {
  const sessionKey = readEnvVar('INK_SESSION_KEY');
  if (sessionKey !== undefined) cred.sessionKey = sessionKey;
  return withRequestParams(cred);
}

function corruptPrincipal(problem: string): McpToolError {
  return new McpToolError(`ink-mcp: INK_PRINCIPAL ${problem}.`, {
    kind: 'credential_rejected',
    hint:
      'It must be the {"uid","device_id"} JSON the onboarding flow captured. Reconnect with your ' +
      'email + password to mint a fresh session.',
  });
}

/**
 * Resolve the STORED principal (uid + device_id) from the environment, or
 * undefined when none is configured. Reading lazily (not at module load)
 * preserves the deferred-config pattern: the server boots and answers the
 * host's install-time tools/list probe with nothing set.
 *
 * Two shapes are accepted, in order:
 *  1. `INK_PRINCIPAL` — a JSON `{ "uid", "device_id" }` blob. This is what the
 *     hosted mcp-host login flow CAPTURES: capture persists exactly one
 *     environment variable, so the minted uid+device_id ride together in one.
 *  2. `INK_UID` + `INK_DEVICE_ID` set directly — the local / manual path, and a
 *     previously-minted session pasted into .env.
 *
 * A half-set direct pair (only one of INK_UID / INK_DEVICE_ID) is treated as
 * "not a complete principal" and returns undefined, so resolution falls through
 * to the email/password mint path or a NoCredentialError that names everything.
 */
export function getStoredCredential(): InkCredential | undefined {
  const principal = readEnvVar('INK_PRINCIPAL');
  if (principal !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(principal);
    } catch {
      throw corruptPrincipal('is not valid JSON');
    }
    // `parsed` is never null/undefined here — readEnvVar already rejects the
    // literal "null"/"undefined", and JSON.parse never yields undefined — so a
    // non-object (a number, a bare string) just destructures to two undefineds
    // and is caught by the string check below.
    const { uid, device_id: deviceId } = parsed as { uid?: unknown; device_id?: unknown };
    if (typeof uid !== 'string' || !uid || typeof deviceId !== 'string' || !deviceId) {
      throw corruptPrincipal('is missing a string "uid" or "device_id"');
    }
    return withStoredParams({ uid, deviceId });
  }
  const uid = readEnvVar('INK_UID');
  const deviceId = readEnvVar('INK_DEVICE_ID');
  if (uid === undefined || deviceId === undefined) return undefined;
  return withStoredParams({ uid, deviceId });
}

/**
 * The email + password collected to MINT a session, or undefined when neither
 * is set. Transient: used once by client.login and NEVER persisted as the
 * principal (the captured uid + device_id are). Both or neither — exactly one
 * set is almost always a typo, and silently ignoring the lone value would hide
 * it. The error is value-free: it never echoes the email or password.
 */
export function getLoginCredentials(): LoginCredentials | undefined {
  const email = readEnvVar('INK_EMAIL');
  // Untrimmed: a leading or trailing space is part of the password.
  const password = readEnvVar('INK_PASSWORD', { trim: false });
  if (email !== undefined && password !== undefined) return { email, password };
  if (email === undefined && password === undefined) return undefined;
  const missing = email === undefined ? 'INK_EMAIL' : 'INK_PASSWORD';
  throw new McpToolError(
    `ink-mcp: INK_EMAIL and INK_PASSWORD must be set together or not at all (${missing} is missing). ` +
      `Set both to onboard by minting a session, or set a minted INK_UID + INK_DEVICE_ID directly.`,
  );
}

/** True when login creds are configured, without throwing on a partial pair. */
function hasLoginCredentials(): boolean {
  return readEnvVar('INK_EMAIL') !== undefined && readEnvVar('INK_PASSWORD') !== undefined;
}

/**
 * The error raised when nothing usable is configured — a stored principal
 * (uid + device_id) nor the email/password needed to mint one. Also the
 * "re-onboard" message surfaced when a minted session is later rejected: the
 * password is never stored, so there is no auto-refresh.
 */
export function noCredentialError(): NoCredentialError {
  return new NoCredentialError(
    'ink-mcp: no Ink Cards credential configured. Set INK_EMAIL and INK_PASSWORD to onboard ' +
      '(they mint a uid + device_id, which is kept; the password never is), or set a previously-minted ' +
      'INK_UID and INK_DEVICE_ID directly. Never commit these — keep them out of git.',
  );
}

/** True when a stored principal OR email/password to mint one is configured. */
export function hasCredential(): boolean {
  try {
    if (getStoredCredential() !== undefined) return true;
  } catch {
    // A corrupt INK_PRINCIPAL still counts as "something configured": surface it
    // as a real error on use rather than as a bare no_credential.
    return true;
  }
  return hasLoginCredentials();
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
// A Node timer holds at most 2^31-1 ms and fires at once above that. An upload multiplies this by 4.
const MAX_REQUEST_TIMEOUT_MS = Math.floor((2 ** 31 - 1) / 4);

/** Per-request timeout; INK_REQUEST_TIMEOUT_MS overrides, junk or out of range → the default. */
export function getRequestTimeoutMs(): number {
  return readIntEnv('INK_REQUEST_TIMEOUT_MS', { default: DEFAULT_REQUEST_TIMEOUT_MS, min: 1, max: MAX_REQUEST_TIMEOUT_MS })!;
}

/**
 * The only directory a card photo may be read from: INK_UPLOAD_DIR, else
 * ~/Downloads/ink-mcp. An upload hands the file to Ink, and text from outside
 * can reach the model that names the path, so it is kept to a folder the user
 * put photos in on purpose.
 */
export function getUploadDir(): string {
  return readEnvVar('INK_UPLOAD_DIR') ?? join(homedir(), 'Downloads', 'ink-mcp');
}

/** Log every request/response to stderr (credentials redacted). Diagnostic only. */
export function isDebugLog(): boolean {
  return parseBoolEnv('INK_DEBUG_LOG');
}
