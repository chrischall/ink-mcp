import { describe, it, expect, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EdgeBlockedError, McpToolError, UpstreamFormatError } from '@chrischall/mcp-utils';
import { InkApiError, InkClient, isSessionRejection } from '../src/client.js';
import { createSessionCache } from '../src/session-cache.js';
import { calls, callsTo, count, failure, json, refuse, setUpSignIn, stubInk, type Call } from './_sign-in.js';

// After a sign-in: the transport, and the session kept on disk. Signing in
// itself is in client-login.test.ts. Every test asserts the OUTCOME a user sees
// (what is sent, stored, retried or told).

setUpSignIn();

describe('transport failures are actionable', () => {
  it('an HTML page served 200 is a format error, not a raw SyntaxError', async () => {
    stubInk({ other: () => new Response('<html>maintenance</html>', { status: 200, headers: { 'content-type': 'text/html' } }) });
    const err = await failure(new InkClient().post('/countries'));
    expect(err).toBeInstanceOf(UpstreamFormatError);
    expect(err.message).toContain('Ink Cards');
    expect(err.message).not.toContain('maintenance');
  });

  it('a challenge page is reported as an edge block', async () => {
    stubInk({ other: () => new Response('<title>Just a moment...</title>', { status: 403, headers: { 'cf-mitigated': 'challenge' } }) });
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
    stubInk();
    await new InkClient().post('/countries');
    await new InkClient().post('/countries');
    expect(count('/user/login')).toBe(1);
    expect(calls.map((c) => c.body.osversion)).toEqual(Array(4).fill('iOS 1'));
    for (const { body } of callsTo('/countries')) {
      expect(body).toMatchObject({ type: 'iPhone', ux_key: 'ux', amp_device_id: 'amp', special_codes: 'sc' });
      expect(body).not.toHaveProperty('session_key');
    }
  });
});

describe('a minted session survives a restart', () => {
  const file = (): string => join(process.env.HOME!, '.ink-mcp', 'session.json');
  const stored = (): string => readFileSync(file(), 'utf8');
  const store = (uid: string): void => createSessionCache('me@example.com')!.save({ uid, device_id: 'D' });

  // Captured live 2026-12-14: /hello answers success:true to ANY uid, and only
  // `is_authenticated` says whether that uid is signed in.
  const signedOut = (dead: string) => (c: Call) =>
    c.path === '/hello'
      ? json({ result: 'ok', success: true, is_authenticated: c.uid !== dead })
      : c.uid === dead
        ? refuse('please sign in')
        : json({ result: 'ok', success: true });

  it('a second process reuses the session instead of registering another device', async () => {
    stubInk();
    await new InkClient().post('/countries');
    await new InkClient().post('/countries');
    expect(count('/user/login')).toBe(1);
    expect(callsTo('/countries').map((c) => c.uid)).toEqual(['UID-1', 'UID-1']);
  });

  it('stores neither the password nor the email', async () => {
    stubInk();
    await new InkClient().post('/countries');
    expect(stored()).toContain('UID-1');
    expect(stored()).not.toContain('hunter2');
    expect(stored()).not.toContain('me@example.com');
  });

  it('does not hand one account’s session to another email', async () => {
    stubInk();
    await new InkClient().post('/countries');
    process.env.INK_EMAIL = 'other@example.com';
    await new InkClient().post('/countries');
    expect(count('/user/login')).toBe(2);
  });

  it('INK_SESSION_CACHE=false keeps nothing on disk', async () => {
    process.env.INK_SESSION_CACHE = 'false';
    stubInk();
    await new InkClient().post('/countries');
    expect(existsSync(file())).toBe(false);
  });

  it.each([null, { uid: 'X' }, { uid: '', device_id: 'D' }, { uid: 'X', device_id: 1 }])('ignores a stored %j', async (state) => {
    store('OLD');
    writeFileSync(file(), JSON.stringify({ ...(JSON.parse(stored()) as object), state }));
    stubInk();
    await new InkClient().post('/countries');
    expect(count('/user/login')).toBe(1);
  });

  it.each([
    ['HTTP 401', () => json({}, 401)],
    ['HTTP 403', () => json({}, 403)],
    ['an envelope refusal', () => refuse('bad session')],
  ])('replaces a stored session that Ink rejects with %s, once, and replays the call', async (_n, dead) => {
    store('OLD');
    stubInk({ other: (c) => (c.uid === 'OLD' ? dead() : json({ success: true })) });
    const client = new InkClient();
    await Promise.all([client.post('/countries'), client.get('/category/list')]);
    expect(count('/user/login')).toBe(1);
    expect(stored()).not.toContain('OLD');
  });

  it.each([
    ['Ink still accepts the session', () => json({ success: true })],
    ['the check itself fails', () => json({}, 503)],
  ])('keeps a stored session when one call is refused but %s', async (_n, hello) => {
    store('KEPT');
    stubInk({ other: (c) => (c.path === '/hello' ? hello() : refuse('no such item')) });
    expect((await failure(new InkClient().post('/countries'))).message).toMatch(/no such item/);
    expect(calls.map((c) => c.path)).toEqual(['/countries', '/hello']);
    expect(stored()).toContain('KEPT');
  });

  it('replaces a stored session that /hello accepts but reports as signed out', async () => {
    store('OLD');
    stubInk({ other: signedOut('OLD') });
    await expect(new InkClient().post('/countries')).resolves.toMatchObject({ success: true });
    expect(count('/user/login')).toBe(1);
    expect(stored()).not.toContain('OLD');
  });

  it('checkSession replaces a signed-out stored session, once, and then passes', async () => {
    store('OLD');
    stubInk({ other: signedOut('OLD') });
    await expect(new InkClient().checkSession()).resolves.toBeUndefined();
    expect(count('/user/login')).toBe(1);
  });

  it('checkSession reports a signed-out session it was given, without signing in', async () => {
    process.env.INK_UID = 'GIVEN';
    process.env.INK_DEVICE_ID = 'D';
    stubInk({ other: signedOut('GIVEN') });
    const err = await failure(new InkClient().checkSession());
    expect(isSessionRejection(err)).toBe(true);
    expect(err.message).toMatch(/not signed in/);
    expect(err.message).not.toContain('GIVEN');
    expect(count('/user/login')).toBe(0);
  });

  it('does not re-mint for a session it just minted, nor for a server error', async () => {
    stubInk({ other: () => json({}, 401) });
    expect(await failure(new InkClient().post('/countries'))).toBeInstanceOf(InkApiError);
    expect(count('/user/login')).toBe(1);
    stubInk({ other: () => json({}, 500) });
    expect(await failure(new InkClient().post('/countries'))).toMatchObject({ status: 500 });
    expect(count('/user/login')).toBe(1); // reused the stored one; a 500 judges nothing
  });

  it('a cache that cannot be written is reported, not fatal', async () => {
    const dir = join(process.env.HOME!, 'blocked');
    mkdirSync(dir, { recursive: true });
    process.env.INK_SESSION_FILE = dir; // a directory: the write must fail
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubInk();
    await expect(new InkClient().post('/countries')).resolves.toMatchObject({ success: true });
    expect(spy.mock.calls.join('\n')).toMatch(/could not cache the session/);
    chmodSync(dir, 0o700);
  });

  it('a stored session that cannot be deleted is still not reused', async () => {
    store('OLD');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubInk({ other: (c) => (c.uid === 'OLD' ? json({}, 401) : json({ success: true })) });
    const dir = join(process.env.HOME!, '.ink-mcp');
    chmodSync(dir, 0o500);
    try {
      await expect(new InkClient().post('/countries')).resolves.toMatchObject({ success: true });
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});
