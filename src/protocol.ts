// Wire-level constants and the egress allowlist for the Ink Cards API, plus the
// base parameters every request carries. Kept in a leaf module so client.ts and
// the tools share one definition of "what Ink Cards expects on the wire".
//
// Pinned to Ink Cards build 8214 / v70.19.2.
// appversion/version_number identify the APP build to the server; they are NOT
// this package's version and must not be bumped during a release.

/** The one host the signed API path is ever allowed to contact. */
export const BASE_URL = 'https://api-us.freeprintscards.com';

const ALLOWED_HOST = new URL(BASE_URL).host;

/** Where Ink keeps the card previews it renders, and uploaded photos. Read without credentials. */
export const IMAGE_HOSTS = ['d49tagntq5l38.cloudfront.net', 'preview-us.freeprintsgifts.com'];

/** The app identifier the signer and the base params agree on. */
export const APP = 'ink_ios';

// Install-constant base params for build 8214. Device/account-specific values
// (uid, session_key, device_id, ux_key, amp_device_id, osversion, type,
// special_codes) are layered on from config at request time.
export const APP_VERSION = '70.19.2';
export const VERSION_NUMBER = '8214';
const PLATFORM = 'iOS';
const SCALE = '2.000000';

// The onboarding (/hello + /user/login) handshake reports a LOWER-case platform
// and the string is_app="1" in its JSON body — different from the authenticated
// request base params above (platform "iOS", is_app "true" for a POST). These
// are the values captured live from the app's login flow (see FINDINGS.md), so
// they are kept distinct rather than reusing baseParams.
export const LOGIN_PLATFORM = 'ios';
export const LOGIN_IS_APP = '1';
/** The login_from tag the app sends on /user/login (live-verified). */
export const LOGIN_FROM = 'helps';
const DESIGN = '2';
const REF = 'homenoref';

// The app self-reports as an iPad; these are the defaults captured from the
// running app, overridable via INK_OSVERSION / INK_DEVICE_TYPE for a different
// device profile.
export const DEFAULT_OSVERSION = 'iPadOS 27.3,iPad8,6';
export const DEFAULT_DEVICE_TYPE = 'iPad PRO 12.9 (3th generation)';

/**
 * The account/device credential layered onto every authenticated request.
 *
 * The principal is `uid` + `deviceId`, minted by the email/password onboarding
 * flow (client.login → /hello + /user/login). `sessionKey` is OPTIONAL: the
 * signer authenticates with `uid` alone, so a minted session carries none —
 * it is sent only when an operator supplied a captured INK_SESSION_KEY.
 */
export interface InkCredential {
  uid: string;
  deviceId: string;
  sessionKey?: string;
  uxKey?: string;
  ampDeviceId?: string;
  osversion?: string;
  deviceType?: string;
  specialCodes?: string;
}

/**
 * The base parameters shared by every request, as string key/value pairs.
 *
 * `isApp` differs by method: the GET query carries `is_app=1`, the POST JSON
 * body carries `is_app=true` (observed in capture). Endpoint-specific params
 * are merged on top by the caller.
 */
export function baseParams(cred: InkCredential, isApp: '1' | 'true'): Record<string, string> {
  const params: Record<string, string> = {
    app: APP,
    platform: PLATFORM,
    appversion: APP_VERSION,
    version_number: VERSION_NUMBER,
    device_id: cred.deviceId,
    uid: cred.uid,
    scale: SCALE,
    osversion: cred.osversion ?? DEFAULT_OSVERSION,
    type: cred.deviceType ?? DEFAULT_DEVICE_TYPE,
    design: DESIGN,
    ref: REF,
    is_app: isApp,
  };
  // Optional params are included only when configured, so a request matches the
  // app's shape (which omits what it has no value for) rather than sending blanks.
  // session_key is one of them now: a minted (email/password) session has none,
  // and the signer authenticates with uid alone, so it is sent only when set.
  if (cred.sessionKey !== undefined) params.session_key = cred.sessionKey;
  if (cred.uxKey !== undefined) params.ux_key = cred.uxKey;
  if (cred.ampDeviceId !== undefined) params.amp_device_id = cred.ampDeviceId;
  if (cred.specialCodes !== undefined) params.special_codes = cred.specialCodes;
  return params;
}

/**
 * Pre-flight egress guard: every constructed request URL passes through here
 * before `fetch`, so a refactor or a compromised dependency that pointed the
 * signed, credential-bearing request at another host throws instead of leaking
 * the session key. Every URL is `${BASE_URL}${path}` with a leading-'/' path,
 * so today this always passes — that is the point.
 */
export function assertInkUrl(rawUrl: string): void {
  let host: string;
  try {
    host = new URL(rawUrl).host;
  } catch {
    throw new Error(`ink-mcp: refusing malformed request URL "${rawUrl}"`);
  }
  if (host !== ALLOWED_HOST) {
    throw new Error(
      `ink-mcp: refusing request to non-Ink host "${host}" — only ${ALLOWED_HOST} is allowed.`,
    );
  }
}
