import { describe, it, expect, vi } from 'vitest';
import { InkClient, LoginRejectedError } from '../src/client.js';
import { Signer } from '../src/signer.js';
import { APP } from '../src/protocol.js';
import { isNoCredentialError } from '../src/config.js';
import { SIGN_KEY, SIGNV2_KEY, calls, callsTo, count, failure, json, refuse, setUpSignIn, stubInk, type Call } from './_sign-in.js';

// Signing in: what is sent, how often, and what is remembered or logged.
// What happens to the session afterwards is in login-hardening.test.ts.

setUpSignIn();

// A signature covers the uid, so recomputing it proves which uid was signed.
const signatureOver = (uid: string, call: Call): string =>
  Signer.fromKeys(SIGN_KEY, SIGNV2_KEY).sign(APP, uid, call.headers['sign-timestamp']!);

describe('a sign-in', () => {
  it('sends /hello, then /user/login with the uid that /hello returned, and gives back only uid + device_id', async () => {
    stubInk();
    const result = await new InkClient().login('me@example.com', 'hunter2');
    expect(result).toEqual({
      uid: 'UID-1',
      device_id: expect.stringMatching(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/),
    });
    expect(calls.map((c) => c.path)).toEqual(['/hello', '/user/login']);

    const [hello, login] = calls as [Call, Call];
    expect(hello.body).toMatchObject({ uid: '', device_id: result.device_id, platform: 'ios', is_app: '1', app: 'ink_ios' });
    expect(JSON.stringify(hello.body)).not.toContain('hunter2');
    expect(hello.headers.sign).toBe(signatureOver('', hello));
    expect(login.body).toMatchObject({
      uid: 'UID-1',
      device_id: result.device_id,
      email: 'me@example.com',
      password: 'hunter2',
      login_from: 'helps',
    });
    expect(login.headers.sign).toBe(signatureOver('UID-1', login));
  });

  it('is decided by success:true alone, whatever `result` says', async () => {
    stubInk({ login: () => json({ success: true, result: 'logged_in' }) });
    await expect(new InkClient().login('me@example.com', 'hunter2')).resolves.toMatchObject({ uid: 'UID-1' });
  });

  it('happens once per client: calls share it, at the same time or later, and carry its uid', async () => {
    process.env.INK_SESSION_CACHE = 'false'; // or the file could hide a second sign-in
    stubInk();
    const client = new InkClient();
    await Promise.all([client.get('/category/list'), client.post('/app/list')]);
    await client.post('/countries');
    expect(calls.map((c) => c.path)).toEqual(['/hello', '/user/login', '/category/list', '/app/list', '/countries']);
    for (const call of calls.slice(2)) {
      expect(call.uid).toBe('UID-1');
      expect(call.headers.sign).toBe(signatureOver('UID-1', call));
    }
  });

  it('is impossible with nothing configured, and the error says so', async () => {
    delete process.env.INK_EMAIL;
    delete process.env.INK_PASSWORD;
    stubInk();
    const client = new InkClient();
    expect(isNoCredentialError(await failure(client.get('/category/list')))).toBe(true);
    expect(isNoCredentialError(await failure((async () => client.credentialStatus())()))).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('password handling', () => {
  it('sends a password with leading/trailing spaces exactly as configured', async () => {
    process.env.INK_PASSWORD = '  spaced pw ';
    stubInk();
    await new InkClient().post('/countries');
    expect(callsTo('/user/login')[0]!.body.password).toBe('  spaced pw ');
  });

  it.each([
    ['a plain password', 'hunter2', ['hunter2']],
    ['one that JSON escapes', 'qu"ote\\slash', ['ote', 'slash']],
  ])('never logs %s, nor the email or uid', async (_name, password, traces) => {
    process.env.INK_PASSWORD = password;
    process.env.INK_DEBUG_LOG = 'true';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubInk();
    await new InkClient().post('/countries');
    const logged = spy.mock.calls.join('\n');
    expect(logged).toContain('<password>');
    for (const secret of [...traces, 'me@example.com', 'UID-1']) expect(logged).not.toContain(secret);
  });

  it('scrubs a credential echoed in an HTTP error body or an envelope message', async () => {
    stubInk({ login: () => new Response('no user with password hunter2', { status: 500 }) });
    expect((await failure(new InkClient().post('/countries'))).message).not.toContain('hunter2');
    stubInk({ login: () => refuse('hunter2 is wrong') });
    expect((await failure(new InkClient().post('/countries'))).message).not.toContain('hunter2');
    stubInk({ other: (c) => refuse(`unknown uid ${c.uid}`) });
    expect((await failure(new InkClient().post('/countries'))).message).toMatch(/unknown uid <uid>/);
  });
});

describe('a refused sign-in is never sent twice', () => {
  it("repeats Ink's own reason, so an outage is not reported as a bad password", async () => {
    stubInk({ login: () => refuse('Service temporarily unavailable') });
    const err = await failure(new InkClient().post('/countries'));
    expect(err).toBeInstanceOf(LoginRejectedError);
    expect(err.message).toMatch(/login failed.*Service temporarily unavailable/s);
    expect(err.message).not.toMatch(/was not accepted/);
    expect((err as LoginRejectedError).hint).toMatch(/INK_EMAIL \/ INK_PASSWORD.*restart/s);
  });

  it.each([
    ['an envelope refusal', () => refuse('bad')],
    ['HTTP 401', () => json({ message: 'no' }, 401)],
    ['HTTP 403', () => json({ message: 'no' }, 403)],
  ])('after %s, by another call or by ink_login', async (_name, refusal) => {
    stubInk({ login: refusal });
    const client = new InkClient();
    const first = await failure(client.post('/countries'));
    expect(first).toBeInstanceOf(LoginRejectedError);
    expect(await failure(client.post('/countries'))).toBe(first);
    expect(await failure(client.login('me@example.com', 'hunter2'))).toBe(first);
    expect(count('/user/login')).toBe(1);
  });

  it('whatever the case or spacing of the email, but a corrected password is tried', async () => {
    stubInk({ login: (c) => (c.body.password === 'right' ? json({ success: true }) : refuse()) });
    const client = new InkClient();
    expect(await failure(client.login('me@example.com', 'wrong'))).toBeInstanceOf(LoginRejectedError);
    expect(await failure(client.login('ME@example.com ', 'wrong'))).toBeInstanceOf(LoginRejectedError);
    expect(count('/user/login')).toBe(1);
    expect(count('/hello')).toBe(1);
    await expect(client.login('me@example.com', 'right')).resolves.toMatchObject({ uid: 'UID-2' });
  });

  it('when sign-ins overlap, from any route', async () => {
    stubInk({ login: () => refuse('no') });
    const client = new InkClient();
    const tries = [client.login('me@example.com', 'hunter2'), client.login('ME@example.com ', 'hunter2'), client.post('/countries')];
    for (const t of await Promise.allSettled(tries)) {
      expect(t).toMatchObject({ status: 'rejected', reason: expect.any(LoginRejectedError) });
    }
    expect(count('/user/login')).toBe(1);
  });
});

describe('a failure that never judged the password is retried', () => {
  it.each([
    ['a 5xx', () => json({}, 503)],
    ['an answer that does not say', () => json({ hello: 1 })],
    ['an empty answer', () => new Response('')],
    ['an edge block', () => new Response('<title>Just a moment...</title>', { status: 403, headers: { 'cf-mitigated': 'challenge' } })],
  ])('after %s from /user/login', async (_name, bad) => {
    stubInk({ login: (_c, n) => (n === 1 ? bad() : json({ success: true })) });
    const client = new InkClient();
    expect(await failure(client.post('/countries'))).not.toBeInstanceOf(LoginRejectedError);
    await expect(client.post('/countries')).resolves.toMatchObject({ success: true });
  });

  it.each([
    ['no uid', { result: 'ok', success: true }],
    ['success:false', { success: false, uid: 'UID-1' }],
  ])('after a /hello with %s, which stops before the password is sent', async (_name, bad) => {
    stubInk({ hello: (_c, n) => json(n === 1 ? bad : { success: true, uid: 'UID-2' }) });
    const client = new InkClient();
    // Two calls at once share the one failed handshake.
    const errors = await Promise.all([failure(client.post('/countries')), failure(client.post('/countries'))]);
    for (const err of errors) {
      expect(err).not.toBeInstanceOf(LoginRejectedError);
      expect(err.message).toMatch(/did not return a device uid.*handshake failed/);
    }
    expect(calls.map((c) => c.path)).toEqual(['/hello']);
    await expect(client.post('/countries')).resolves.toMatchObject({ success: true });
    expect(calls.map((c) => c.path)).toEqual(['/hello', '/hello', '/user/login', '/countries']);
  });
});
