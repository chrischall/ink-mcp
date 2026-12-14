import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InkClient, LoginRejectedError } from '../src/client.js';
import { Signer } from '../src/signer.js';
import { APP } from '../src/protocol.js';
import { isNoCredentialError } from '../src/config.js';

// Provided keys → the signer is deterministic (no bundle), so a reference Signer
// can recompute the expected `sign` and prove the uid was threaded into it.
const SIGN_KEY = 'ink_sign_key_8214abc'; // 20
const SIGNV2_KEY = 'ink_signv2_key_0123456789abcdefghij_xyz_'; // 40
const refSigner = Signer.fromKeys(SIGN_KEY, SIGNV2_KEY);

const HELLO_UID = 'u'.repeat(50); // the ~50-char provisional device uid

type FetchCall = { url: string; init: RequestInit };
let calls: FetchCall[] = [];

// Route the mock by path: /hello then /user/login. Each entry is a responder.
function stubFlow(responders: { hello: () => Response; login: () => Response }): void {
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const path = new URL(url).pathname;
    if (path === '/hello') return Promise.resolve(responders.hello());
    if (path === '/user/login') return Promise.resolve(responders.login());
    return Promise.resolve(new Response('{}', { status: 200 }));
  });
}

const okHello = (): Response =>
  new Response(JSON.stringify({ result: 'ok', success: true, uid: HELLO_UID }), { status: 200, statusText: 'OK' });
const okLogin = (): Response =>
  new Response(JSON.stringify({ result: 'ok', success: true }), { status: 200, statusText: 'OK' });

function bodyOf(call: FetchCall): Record<string, unknown> {
  return JSON.parse(call.init.body as string);
}
function headersOf(call: FetchCall): Record<string, string> {
  return call.init.headers as Record<string, string>;
}

beforeEach(() => {
  calls = [];
  process.env.INK_SIGN_KEY = SIGN_KEY;
  process.env.INK_SIGNV2_KEY = SIGNV2_KEY;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('InkClient.login (hello → user/login happy path)', () => {
  it('mints {uid, device_id}: /hello then /user/login, threading uid into the signer', async () => {
    stubFlow({ hello: okHello, login: okLogin });
    const result = await new InkClient().login('me@example.com', 'hunter2');

    expect(result.uid).toBe(HELLO_UID);
    // device_id is a generated UPPERCASE UUID.
    expect(result.device_id).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/);

    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/hello', '/user/login']);

    // /hello: uid empty, device_id carried, lower-case platform + is_app "1".
    const hello = bodyOf(calls[0]!);
    expect(hello.uid).toBe('');
    expect(hello.device_id).toBe(result.device_id);
    expect(hello.platform).toBe('ios');
    expect(hello.is_app).toBe('1');
    expect(hello.app).toBe('ink_ios');
    // /hello is signed over an EMPTY uid.
    const hHello = headersOf(calls[0]!);
    expect(hHello.sign).toBe(refSigner.sign(APP, '', hHello['sign-timestamp']!));

    // /user/login: carries the /hello uid, email, password and login_from.
    const login = bodyOf(calls[1]!);
    expect(login.uid).toBe(HELLO_UID);
    expect(login.device_id).toBe(result.device_id);
    expect(login.email).toBe('me@example.com');
    expect(login.password).toBe('hunter2');
    expect(login.login_from).toBe('helps');
    // /user/login is signed over the uid /hello returned — the uid is threaded in.
    const hLogin = headersOf(calls[1]!);
    expect(hLogin.sign).toBe(refSigner.sign(APP, HELLO_UID, hLogin['sign-timestamp']!));
  });

  it('never persists the password: it appears only in the /user/login body', async () => {
    stubFlow({ hello: okHello, login: okLogin });
    await new InkClient().login('me@example.com', 'hunter2');
    expect(JSON.stringify(bodyOf(calls[0]!))).not.toContain('hunter2'); // not in /hello
    expect(bodyOf(calls[1]!).password).toBe('hunter2'); // only here, sent once
  });
});

describe('InkClient.login failure', () => {
  it('throws a LoginRejectedError (re-onboard advice) when /user/login returns success:false', async () => {
    stubFlow({
      hello: okHello,
      login: () =>
        new Response(JSON.stringify({ result: 'error', success: false, message: 'bad creds' }), {
          status: 200,
          statusText: 'OK',
        }),
    });
    const err = await new InkClient().login('me@example.com', 'wrong').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LoginRejectedError);
    expect((err as Error).message).toMatch(/login failed.*bad creds/s);
    expect((err as LoginRejectedError).hint).toMatch(/INK_EMAIL \/ INK_PASSWORD.*restart/s);
  });

  it('throws when /hello does not return a device uid', async () => {
    stubFlow({
      hello: () => new Response(JSON.stringify({ result: 'ok', success: true }), { status: 200 }),
      login: okLogin,
    });
    await expect(new InkClient().login('me@example.com', 'hunter2')).rejects.toThrow(
      /did not return a device uid/,
    );
    // The login step must not run when the handshake failed.
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/hello']);
  });

  it('throws when /hello reports success:false', async () => {
    stubFlow({
      hello: () => new Response(JSON.stringify({ success: false, uid: HELLO_UID }), { status: 200 }),
      login: okLogin,
    });
    await expect(new InkClient().login('me@example.com', 'hunter2')).rejects.toThrow(/handshake failed/);
  });
});

describe('InkClient credential resolution via the mint path', () => {
  it('mints from INK_EMAIL + INK_PASSWORD, then signs the request with the minted uid', async () => {
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'hunter2';
    stubFlow({
      hello: okHello,
      login: okLogin,
    });
    // Reuse the flow stub but also answer the real catalog GET.
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      if (path === '/hello') return Promise.resolve(okHello());
      if (path === '/user/login') return Promise.resolve(okLogin());
      return Promise.resolve(
        new Response(JSON.stringify({ result: 'ok', success: true, categories: [] }), { status: 200 }),
      );
    });

    const data = await new InkClient().get<{ success: boolean }>('/category/list');
    expect(data.success).toBe(true);

    const paths = calls.map((c) => new URL(c.url).pathname);
    expect(paths).toEqual(['/hello', '/user/login', '/category/list']);

    // The catalog GET carries the MINTED uid and is signed with it.
    const getCall = calls[2]!;
    const url = new URL(getCall.url);
    expect(url.searchParams.get('uid')).toBe(HELLO_UID);
    // A minted session has no session_key.
    expect(url.searchParams.has('session_key')).toBe(false);
  });

  it('caches the minted credential — logs in once across two calls', async () => {
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'hunter2';
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      if (path === '/hello') return Promise.resolve(okHello());
      if (path === '/user/login') return Promise.resolve(okLogin());
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
    });

    const client = new InkClient();
    await client.post('/app/list');
    await client.post('/countries');
    const logins = calls.filter((c) => new URL(c.url).pathname === '/user/login');
    expect(logins).toHaveLength(1); // minted once, reused
  });

  it('throws NoCredentialError when nothing is configured', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 200 }));
    try {
      await new InkClient().get('/category/list');
      throw new Error('should have thrown');
    } catch (e) {
      expect(isNoCredentialError(e)).toBe(true);
    }
  });

  it('credentialStatus throws NoCredentialError when nothing is configured', () => {
    try {
      new InkClient().credentialStatus();
      throw new Error('should have thrown');
    } catch (e) {
      expect(isNoCredentialError(e)).toBe(true);
    }
  });
});

describe('InkClient credential resolution concurrency', () => {
  it('mints once for concurrent first calls — they share one in-flight resolve', async () => {
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'hunter2';
    let logins = 0;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const path = new URL(url).pathname;
      if (path === '/hello') return Promise.resolve(okHello());
      if (path === '/user/login') {
        logins++;
        return Promise.resolve(okLogin());
      }
      return Promise.resolve(
        new Response(JSON.stringify({ result: 'ok', success: true }), { status: 200 }),
      );
    });

    const client = new InkClient();
    // Two calls fired before the first mint finishes; both must await the SAME
    // login, not kick off a second /hello + /user/login (an orphaned device).
    const [a, b] = await Promise.all([
      client.get<{ success: boolean }>('/category/list'),
      client.post<{ success: boolean }>('/app/list'),
    ]);
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    expect(logins).toBe(1);
    // Both signed requests carry the one minted uid.
    const signed = calls.filter((c) => !['/hello', '/user/login'].includes(new URL(c.url).pathname));
    expect(signed).toHaveLength(2);
    for (const c of signed) {
      const body = c.init.body ? JSON.parse(c.init.body as string) : undefined;
      const uid = body?.uid ?? new URL(c.url).searchParams.get('uid');
      expect(uid).toBe(HELLO_UID);
    }
  });

  it('clears the in-flight resolve after a TRANSIENT mint failure so a later call retries', async () => {
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'hunter2';
    let logins = 0;
    let helloShouldFail = true; // a /hello hiccup is transient, not a rejection
    vi.stubGlobal('fetch', (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/hello') {
        return Promise.resolve(
          helloShouldFail
            ? new Response(JSON.stringify({ success: false }), { status: 200 })
            : okHello(),
        );
      }
      if (path === '/user/login') {
        logins++;
        return Promise.resolve(okLogin());
      }
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
    });

    const client = new InkClient();
    // Two concurrent calls share the one failing mint.
    const [r1, r2] = await Promise.all([
      client.get('/category/list').then(() => 'ok', () => 'err'),
      client.get('/category/list').then(() => 'ok', () => 'err'),
    ]);
    expect([r1, r2]).toEqual(['err', 'err']);
    expect(logins).toBe(0); // the handshake failed before /user/login

    // Transient → not negatively cached → the in-flight promise was cleared, so
    // a later call retries the whole mint and succeeds.
    helloShouldFail = false;
    const data = await client.get<{ success: boolean }>('/category/list');
    expect(data.success).toBe(true);
    expect(logins).toBe(1);
  });
});

describe('InkClient negative-caches a rejected login', () => {
  it('a wrong password hits /user/login exactly once; the retry throws the cached rejection', async () => {
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'wrong';
    let logins = 0;
    vi.stubGlobal('fetch', (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/hello') return Promise.resolve(okHello());
      if (path === '/user/login') {
        logins++;
        return Promise.resolve(new Response(JSON.stringify({ success: false, message: 'bad' }), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
    });

    const client = new InkClient();
    const first = await client.get('/category/list').catch((e: unknown) => e);
    expect(first).toBeInstanceOf(LoginRejectedError);

    // Second call must NOT re-attempt /user/login — it short-circuits to the
    // cached rejection (retrying a bad password risks locking the account).
    const second = await client.get('/category/list').catch((e: unknown) => e);
    expect(second).toBe(first); // the very same cached error instance
    expect(logins).toBe(1);
  });

  it('does NOT negatively cache a transient mint failure — a later call retries', async () => {
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'hunter2';
    let helloShouldFail = true;
    let helloCalls = 0;
    vi.stubGlobal('fetch', (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/hello') {
        helloCalls++;
        // A /hello handshake failure is transient (not a credential rejection).
        return Promise.resolve(
          helloShouldFail
            ? new Response(JSON.stringify({ success: false }), { status: 200 })
            : okHello(),
        );
      }
      if (path === '/user/login') return Promise.resolve(okLogin());
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
    });

    const client = new InkClient();
    const first = await client.get('/category/list').catch((e: unknown) => e);
    expect(first).toBeInstanceOf(Error);
    expect(first).not.toBeInstanceOf(LoginRejectedError);
    expect((first as Error).message).toMatch(/handshake failed/);

    // Not cached → the mint is attempted again (a second /hello runs).
    helloShouldFail = false;
    const data = await client.get<{ success: boolean }>('/category/list');
    expect(data.success).toBe(true);
    expect(helloCalls).toBe(2);
  });
});

describe('InkClient.login debug logging', () => {
  it('redacts the password (and email) from stderr logs', async () => {
    process.env.INK_DEBUG_LOG = 'true';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFlow({ hello: okHello, login: okLogin });
    await new InkClient().login('secret-user@example.com', 'super-secret-pw');
    const logged = spy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toMatch(/<password>/);
    expect(logged).not.toContain('super-secret-pw');
    expect(logged).not.toContain('secret-user@example.com');
    spy.mockRestore();
  });
});
