import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EdgeBlockedError, McpToolError, UpstreamFormatError } from '@chrischall/mcp-utils';
import { InkApiError, InkClient, LoginRejectedError, isSessionRejection } from '../src/client.js';
import { getLoginCredentials } from '../src/config.js';

// The sign-in and transport failures found by the 2026-12-14 audit. Every test
// asserts the OUTCOME a user sees (what is logged, sent, retried or told).

type Responder = (body: Record<string, unknown>, n: number) => Response | Promise<Response>;
let calls: Array<{ path: string; body: Record<string, unknown>; uid: string }> = [];

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const refuse = (message?: string): Response => json({ result: 'error', success: false, message });

// Mints UID-1, UID-2, … so a second mint is visible in the uid a request carries.
function stub(routes: { hello?: Responder; login?: Responder; other?: Responder } = {}): void {
  let hellos = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
    const uid = String(body.uid ?? u.searchParams.get('uid'));
    calls.push({ path: u.pathname, body, uid });
    const n = calls.filter((c) => c.path === u.pathname).length;
    if (u.pathname === '/hello' && uid === '') {
      hellos++;
      return routes.hello ? routes.hello(body, n) : json({ success: true, uid: `UID-${hellos}` });
    }
    if (u.pathname === '/user/login') return routes.login ? routes.login(body, n) : json({ success: true });
    return routes.other ? routes.other({ ...body, uid }, n) : json({ result: 'ok', success: true });
  });
}
const count = (path: string): number => calls.filter((c) => c.path === path).length;

// A typed failure that also FAILS when the promise resolves.
async function failure(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a rejection, but the promise resolved');
}

beforeEach(() => {
  calls = [];
  process.env.INK_SIGN_KEY = 'ink_sign_key_8214abc';
  process.env.INK_SIGNV2_KEY = 'ink_signv2_key_0123456789abcdefghij_xyz_';
  process.env.INK_EMAIL = 'me@example.com';
  process.env.INK_PASSWORD = 'hunter2';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('password handling', () => {
  it('sends a password with leading/trailing spaces exactly as configured', async () => {
    process.env.INK_PASSWORD = '  spaced pw ';
    expect(getLoginCredentials()!.password).toBe('  spaced pw ');
    stub();
    await new InkClient().post('/countries');
    expect(calls.find((c) => c.path === '/user/login')!.body.password).toBe('  spaced pw ');
  });

  it('never logs a password that JSON escapes (quotes, backslashes)', async () => {
    process.env.INK_PASSWORD = 'qu"ote\\slash';
    process.env.INK_DEBUG_LOG = 'true';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stub();
    await new InkClient().post('/countries');
    const logged = spy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('<password>');
    expect(logged).not.toContain('ote');
    expect(logged).not.toContain('slash');
  });

  it('scrubs a credential echoed in an HTTP error body or an envelope message', async () => {
    stub({ login: () => new Response('no user with password hunter2', { status: 500 }) });
    expect((await failure(new InkClient().post('/countries'))).message).not.toContain('hunter2');
    stub({ login: () => refuse('hunter2 is wrong') });
    expect((await failure(new InkClient().post('/countries'))).message).not.toContain('hunter2');
    stub({ other: (b) => refuse(`unknown uid ${String(b.uid)}`) });
    expect((await failure(new InkClient().post('/countries'))).message).toMatch(/unknown uid <uid>/);
  });
});

describe('what counts as a rejected sign-in', () => {
  it("repeats Ink's own reason, so an outage is not reported as a bad password", async () => {
    stub({ login: () => refuse('Service temporarily unavailable') });
    const err = await failure(new InkClient().post('/countries'));
    expect(err).toBeInstanceOf(LoginRejectedError);
    expect(err.message).toContain('Service temporarily unavailable');
    expect(err.message).not.toMatch(/was not accepted/);
  });

  it.each([401, 403])('treats HTTP %i from /user/login as a rejection and does not try again', async (status) => {
    stub({ login: () => json({ message: 'no' }, status) });
    const client = new InkClient();
    expect(await failure(client.post('/countries'))).toBeInstanceOf(LoginRejectedError);
    await failure(client.post('/countries'));
    expect(count('/user/login')).toBe(1);
  });

  it.each([
    ['a 5xx', () => json({}, 503)],
    ['an answer that never judged the credential', () => json({ hello: 1 })],
    ['an empty answer', () => new Response('', { status: 200 })],
    ['an edge block', () => new Response('<title>Just a moment...</title>', { status: 403, headers: { 'cf-mitigated': 'challenge' } })],
  ])('retries after %s', async (_name, bad) => {
    stub({ login: (_b, n) => (n === 1 ? bad() : json({ success: true })) });
    const client = new InkClient();
    expect(await failure(client.post('/countries'))).not.toBeInstanceOf(LoginRejectedError);
    await expect(client.post('/countries')).resolves.toMatchObject({ success: true });
  });
});

describe('a successful sign-in', () => {
  it('is decided by success:true alone, whatever `result` says', async () => {
    stub({ login: () => json({ success: true, result: 'logged_in' }) });
    await expect(new InkClient().login('me@example.com', 'hunter2')).resolves.toMatchObject({ uid: 'UID-1' });
  });
});

describe('lockout protection covers every route to /user/login', () => {
  it('login() refuses to resend a rejected email + password, but tries a corrected one', async () => {
    stub({ login: (b) => (b.password === 'right' ? json({ success: true }) : refuse()) });
    const client = new InkClient();
    expect(await failure(client.login('me@example.com', 'wrong'))).toBeInstanceOf(LoginRejectedError);
    expect(await failure(client.login('ME@example.com ', 'wrong'))).toBeInstanceOf(LoginRejectedError);
    expect(count('/user/login')).toBe(1);
    expect(count('/hello')).toBe(1);
    await expect(client.login('me@example.com', 'right')).resolves.toMatchObject({ uid: 'UID-2' });
  });

  it('sends a wrong password once when sign-ins overlap, from any route', async () => {
    stub({ login: () => refuse('no') });
    const client = new InkClient();
    const tries = [client.login('me@example.com', 'hunter2'), client.login('ME@example.com ', 'hunter2'), client.post('/countries')];
    for (const t of await Promise.allSettled(tries)) {
      expect(t).toMatchObject({ status: 'rejected', reason: expect.any(LoginRejectedError) });
    }
    expect(count('/user/login')).toBe(1);
  });

  it('a rejection from the env route also blocks the tool route', async () => {
    stub({ login: () => refuse() });
    const client = new InkClient();
    await failure(client.post('/countries'));
    await failure(client.login('me@example.com', 'hunter2'));
    expect(count('/user/login')).toBe(1);
  });
});

describe('transport failures are actionable', () => {
  it('an HTML page served 200 is a format error, not a raw SyntaxError', async () => {
    stub({ other: () => new Response('<html>maintenance</html>', { status: 200, headers: { 'content-type': 'text/html' } }) });
    const err = await failure(new InkClient().post('/countries'));
    expect(err).toBeInstanceOf(UpstreamFormatError);
    expect(err.message).toContain('Ink Cards');
    expect(err.message).not.toContain('maintenance');
  });

  it('a challenge page is reported as an edge block', async () => {
    stub({ other: () => new Response('<title>Just a moment...</title>', { status: 403, headers: { 'cf-mitigated': 'challenge' } }) });
    expect(await failure(new InkClient().post('/countries'))).toBeInstanceOf(EdgeBlockedError);
  });

  it('an unreachable host is named', async () => {
    vi.stubGlobal('fetch', async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) });
    });
    const err = await failure(new InkClient().post('/countries'));
    expect(err).toBeInstanceOf(McpToolError);
    expect(err.message).toMatch(/api-us\.freeprintscards\.com.*ENOTFOUND/);
  });
});

describe('redirects', () => {
  it('are refused, so the sign-in details never reach another address', async () => {
    const inits: RequestInit[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      inits.push(init);
      return new Response('', { status: 307, headers: { location: 'https://elsewhere.example/' } });
    });
    expect(await failure(new InkClient().post('/countries'))).toMatchObject({ status: 307 });
    expect(inits).toHaveLength(1);
    expect(inits[0]!.redirect).toBe('manual');
  });
});

describe('optional settings with an email + password sign-in', () => {
  it('go with every request, from the sign-in on, and after a restart', async () => {
    Object.assign(process.env, {
      INK_OSVERSION: 'iOS 1', INK_DEVICE_TYPE: 'iPhone', INK_UX_KEY: 'ux', INK_AMP_DEVICE_ID: 'amp', INK_SPECIAL_CODES: 'sc',
      INK_SESSION_KEY: 'from-another-session',
    });
    stub();
    await new InkClient().post('/countries');
    await new InkClient().post('/countries');
    expect(count('/user/login')).toBe(1);
    expect(calls.map((c) => c.body.osversion)).toEqual(Array(4).fill('iOS 1'));
    for (const { body } of calls.filter((c) => c.path === '/countries')) {
      expect(body).toMatchObject({ type: 'iPhone', ux_key: 'ux', amp_device_id: 'amp', special_codes: 'sc' });
      expect(body).not.toHaveProperty('session_key');
    }
  });
});

describe('a minted session survives a restart', () => {
  const file = (): string => join(process.env.HOME!, '.ink-mcp', 'session.json');

  it('a second process reuses the session instead of registering another device', async () => {
    stub();
    await new InkClient().post('/countries');
    await new InkClient().post('/countries');
    expect(count('/user/login')).toBe(1);
    expect(calls.filter((c) => c.path === '/countries').map((c) => c.uid)).toEqual(['UID-1', 'UID-1']);
  });

  it('stores neither the password nor the email', async () => {
    stub();
    await new InkClient().post('/countries');
    const stored = readFileSync(file(), 'utf8');
    expect(stored).toContain('UID-1');
    expect(stored).not.toContain('hunter2');
    expect(stored).not.toContain('me@example.com');
  });

  it('does not hand one account’s session to another email', async () => {
    stub();
    await new InkClient().post('/countries');
    process.env.INK_EMAIL = 'other@example.com';
    await new InkClient().post('/countries');
    expect(count('/user/login')).toBe(2);
  });

  it('INK_SESSION_CACHE=false keeps nothing on disk', async () => {
    process.env.INK_SESSION_CACHE = 'false';
    stub();
    await new InkClient().post('/countries');
    expect(existsSync(file())).toBe(false);
  });

  it('ignores a stored record of the wrong shape', async () => {
    stub();
    await new InkClient().post('/countries');
    for (const state of [null, { uid: 'X' }, { uid: '', device_id: 'D' }, { uid: 'X', device_id: 1 }]) {
      const envelope = JSON.parse(readFileSync(file(), 'utf8')) as { state: unknown };
      writeFileSync(file(), JSON.stringify({ ...envelope, state }));
      const before = count('/user/login');
      await new InkClient().post('/countries');
      expect(count('/user/login')).toBe(before + 1);
    }
  });

  it.each([
    ['HTTP 401', () => json({}, 401)],
    ['HTTP 403', () => json({}, 403)],
    ['an envelope refusal', () => refuse('bad session')],
  ])('replaces a stored session that Ink rejects with %s, once, and replays the call', async (_n, dead) => {
    stub();
    await new InkClient().post('/countries');
    stub({ other: (b) => (b.uid === 'OLD' ? dead() : json({ success: true })) });
    const envelope = JSON.parse(readFileSync(file(), 'utf8')) as { state: unknown };
    writeFileSync(file(), JSON.stringify({ ...envelope, state: { uid: 'OLD', device_id: 'D' } }));
    calls = [];
    const client = new InkClient();
    await Promise.all([client.post('/countries'), client.get('/category/list')]);
    expect(count('/user/login')).toBe(1);
    expect(readFileSync(file(), 'utf8')).not.toContain('OLD');
  });

  it.each([
    ['Ink still accepts the session', () => json({ success: true })],
    ['the check itself fails', () => json({}, 503)],
  ])('keeps a stored session when one call is refused but %s', async (_n, hello) => {
    stub();
    await new InkClient().post('/countries');
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname;
      calls.push({ path, body: {}, uid: '' });
      return path === '/hello' ? hello() : refuse('no such item');
    });
    calls = [];
    expect((await failure(new InkClient().post('/countries'))).message).toMatch(/no such item/);
    expect(calls.map((c) => c.path)).toEqual(['/countries', '/hello']);
    expect(readFileSync(file(), 'utf8')).toContain('UID-1');
  });

  // Captured live 2026-12-14: /hello answers success:true to ANY uid, and only
  // `is_authenticated` says whether that uid is signed in.
  const helloFor = (dead: string) => (b: Record<string, unknown>) =>
    calls.at(-1)!.path === '/hello'
      ? json({ result: 'ok', success: true, is_authenticated: b.uid !== dead })
      : b.uid === dead
        ? refuse('please sign in')
        : json({ result: 'ok', success: true });
  const store = async (uid: string): Promise<void> => {
    const { createSessionCache } = await import('../src/session-cache.js');
    createSessionCache('me@example.com')!.save({ uid, device_id: 'D' });
  };

  it('replaces a stored session that /hello accepts but reports as signed out', async () => {
    await store('OLD');
    stub({ other: helloFor('OLD') });
    await expect(new InkClient().post('/countries')).resolves.toMatchObject({ success: true });
    expect(count('/user/login')).toBe(1);
    expect(readFileSync(file(), 'utf8')).not.toContain('OLD');
  });

  it('checkSession replaces a signed-out stored session, once, and then passes', async () => {
    await store('OLD');
    stub({ other: helloFor('OLD') });
    await expect(new InkClient().checkSession()).resolves.toBeUndefined();
    expect(count('/user/login')).toBe(1);
  });

  it('checkSession reports a signed-out session it was given, without signing in', async () => {
    process.env.INK_UID = 'GIVEN';
    process.env.INK_DEVICE_ID = 'D';
    stub({ other: helloFor('GIVEN') });
    const err = await failure(new InkClient().checkSession());
    expect(isSessionRejection(err)).toBe(true);
    expect(err.message).toMatch(/not signed in/);
    expect(err.message).not.toContain('GIVEN');
    expect(count('/user/login')).toBe(0);
  });

  it('does not re-mint for a session it just minted, nor for a server error', async () => {
    stub({ other: () => json({}, 401) });
    expect(await failure(new InkClient().post('/countries'))).toBeInstanceOf(InkApiError);
    expect(count('/user/login')).toBe(1);
    stub({ other: () => json({}, 500) });
    expect(await failure(new InkClient().post('/countries'))).toMatchObject({ status: 500 });
    expect(count('/user/login')).toBe(1); // reused the stored one; a 500 judges nothing
  });

  it('a cache that cannot be written is reported, not fatal', async () => {
    const dir = join(process.env.HOME!, 'blocked');
    mkdirSync(dir, { recursive: true });
    process.env.INK_SESSION_FILE = dir; // a directory: the write must fail
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stub();
    await expect(new InkClient().post('/countries')).resolves.toMatchObject({ success: true });
    expect(spy.mock.calls.join('\n')).toMatch(/could not cache the session/);
    chmodSync(dir, 0o700);
  });

  it('a stored session that cannot be deleted is still not reused', async () => {
    stub();
    const { createSessionCache } = await import('../src/session-cache.js');
    const cache = createSessionCache('me@example.com')!;
    cache.save({ uid: 'OLD', device_id: 'D' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stub({ other: (b) => (b.uid === 'OLD' ? json({}, 401) : json({ success: true })) });
    const dir = join(process.env.HOME!, '.ink-mcp');
    chmodSync(dir, 0o500);
    try {
      await expect(new InkClient().post('/countries')).resolves.toMatchObject({ success: true });
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});
