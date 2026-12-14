import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { InkClient, InkApiError } from '../src/client.js';
import { SignerKeyError } from '../src/signer.js';

const OK_ENVELOPE = { result: 'ok', success: true, message: 'Success', categories: [1, 2] };

function okResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, statusText: 'OK' });
}

type FetchArgs = { url: string; init: RequestInit };
let lastFetch: FetchArgs | undefined;

function stubFetch(impl: (url: string, init: RequestInit) => Promise<Response>): void {
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    lastFetch = { url, init };
    return impl(url, init);
  });
}

beforeEach(() => {
  lastFetch = undefined;
  process.env.INK_SIGN_KEY = 'ink_sign_key_8214abc'; // 20
  process.env.INK_SIGNV2_KEY = 'ink_signv2_key_0123456789abcdefghij_xyz_'; // 40
  process.env.INK_UID = 'UID1';
  process.env.INK_SESSION_KEY = '1:2:3:deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
  process.env.INK_DEVICE_ID = 'DEV1';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('InkClient.get', () => {
  it('signs a GET: query carries base params, the three headers are set, JSON parsed', async () => {
    stubFetch(async () => okResponse(OK_ENVELOPE));
    const data = await new InkClient().get('/category/list');
    expect(data).toEqual(OK_ENVELOPE);
    expect(lastFetch!.init.method).toBe('GET');
    const url = new URL(lastFetch!.url);
    expect(url.host).toBe('api-us.freeprintscards.com');
    expect(url.pathname).toBe('/category/list');
    expect(url.searchParams.get('uid')).toBe('UID1');
    expect(url.searchParams.get('session_key')).toBe('1:2:3:deadbeefdeadbeefdeadbeefdeadbeefdeadbeef');
    expect(url.searchParams.get('is_app')).toBe('1');
    const h = lastFetch!.init.headers as Record<string, string>;
    expect(h.sign).toMatch(/^[0-9A-F]{64}$/);
    expect(h.signv2).toMatch(/^[0-9A-F]{64}$/);
    expect(h['sign-timestamp']).toMatch(/^\d{13}$/);
    expect(lastFetch!.init.body).toBeUndefined();
  });

  it('encodes spaces in the GET query as %20 (matching the app), never "+"', async () => {
    stubFetch(async () => okResponse(OK_ENVELOPE));
    await new InkClient().get('/category/list', { q: 'a b c' });
    // The default osversion/type base params also contain spaces.
    expect(lastFetch!.url).toContain('q=a%20b%20c');
    expect(lastFetch!.url).not.toContain('+');
    // The signed value is the decoded (space) form, so the signature is unchanged.
    const url = new URL(lastFetch!.url);
    expect(url.searchParams.get('q')).toBe('a b c');
    expect(url.searchParams.get('osversion')).toBe('iPadOS 27.3,iPad8,6');
  });
});

describe('InkClient.post', () => {
  it('signs a POST: params in JSON body (is_app=true), empty query, Content-Type set', async () => {
    stubFetch(async () => okResponse({ result: 'ok', success: true }));
    await new InkClient().post('/hello');
    expect(lastFetch!.init.method).toBe('POST');
    const url = new URL(lastFetch!.url);
    expect(url.pathname).toBe('/hello');
    expect(url.search).toBe(''); // empty query → signv2 over ""
    const body = JSON.parse(lastFetch!.init.body as string);
    expect(body.is_app).toBe('true');
    expect(body.uid).toBe('UID1');
    const h = lastFetch!.init.headers as Record<string, string>;
    expect(h['Content-Type']).toBe('application/json');
  });

  it('merges endpoint params into the body', async () => {
    stubFetch(async () => okResponse({ success: true }));
    await new InkClient().post('/some/read', { category_id: '42' });
    const body = JSON.parse(lastFetch!.init.body as string);
    expect(body.category_id).toBe('42');
  });
});

describe('InkClient error handling', () => {
  it('throws InkApiError on an HTTP error, with status', async () => {
    stubFetch(async () => new Response('upstream boom', { status: 500, statusText: 'Server Error' }));
    await expect(new InkClient().get('/category/list')).rejects.toMatchObject({
      name: 'InkApiError',
      status: 500,
    });
  });

  it('throws InkApiError on an HTTP error with an empty body', async () => {
    stubFetch(async () => new Response('', { status: 503, statusText: 'Unavailable' }));
    await expect(new InkClient().get('/category/list')).rejects.toThrow(/503 Unavailable$/);
  });

  it('throws InkApiError when the envelope reports success:false', async () => {
    stubFetch(async () => okResponse({ result: 'error', success: false, message: 'bad session' }));
    await expect(new InkClient().post('/hello')).rejects.toThrow(/refused.*bad session/);
  });

  it('treats a non-ok result value as failure', async () => {
    stubFetch(async () => okResponse({ result: 'fail', success: true }));
    await expect(new InkClient().post('/hello')).rejects.toThrow(InkApiError);
  });

  it('accepts a null/empty body as success', async () => {
    stubFetch(async () => new Response('', { status: 200, statusText: 'OK' }));
    await expect(new InkClient().post('/hello')).resolves.toBeNull();
  });

  it('times out a hung request', async () => {
    process.env.INK_REQUEST_TIMEOUT_MS = '30';
    stubFetch(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    await expect(new InkClient().get('/category/list')).rejects.toThrow(/timed out after 30ms/);
  });
});

describe('InkClient.credentialStatus', () => {
  it('reports source env and non-secret signer facts (bundle path)', () => {
    const s = new InkClient().credentialStatus();
    expect(s.source).toBe('env');
    expect(s.detail.app_build).toBe('8214');
    expect(s.detail.signer_key_lengths).toEqual({ sign: 20, signv2: 40 });
  });
});

describe('InkClient without signing keys', () => {
  it('names the missing keys and sends nothing', async () => {
    delete process.env.INK_SIGN_KEY;
    delete process.env.INK_SIGNV2_KEY;
    stubFetch(async () => okResponse(OK_ENVELOPE));
    await expect(new InkClient().get('/category/list')).rejects.toThrow(/INK_SIGN_KEY is missing/);
    expect(() => new InkClient().credentialStatus()).toThrow(SignerKeyError);
    expect(lastFetch).toBeUndefined();
  });
});

describe('InkClient debug logging', () => {
  it('redacts the session_key from stderr logs', async () => {
    process.env.INK_DEBUG_LOG = 'true';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFetch(async () => okResponse({ success: true }));
    await new InkClient().post('/hello');
    const logged = spy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toMatch(/<session_key>/);
    expect(logged).not.toMatch(/deadbeefdeadbeef/);
    spy.mockRestore();
  });

  it('redacts credentials from the GET query in debug logs (percent-encoded form)', async () => {
    process.env.INK_DEBUG_LOG = 'true';
    process.env.INK_SESSION_KEY = '1:2:3:cafebabecafebabecafebabecafebabecafebabe';
    process.env.INK_DEVICE_ID = 'DEVICE-XYZ-9999';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFetch(async () => okResponse(OK_ENVELOPE));
    await new InkClient().get('/category/list');
    const logged = spy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toMatch(/→ GET/);
    // The session_key is percent-encoded on the GET wire (colons → %3A); the raw
    // scrub alone missed it, leaking the hex. The device_id appears verbatim.
    expect(logged).not.toMatch(/cafebabecafebabe/);
    expect(logged).not.toContain('DEVICE-XYZ-9999');
    expect(logged).toMatch(/<session_key>/);
    spy.mockRestore();
  });

  it('logs a GET (no body) without a body line', async () => {
    process.env.INK_DEBUG_LOG = 'true';
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubFetch(async () => okResponse(OK_ENVELOPE));
    await new InkClient().get('/category/list');
    const logged = spy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toMatch(/→ GET/);
    expect(logged).not.toMatch(/body:/);
    spy.mockRestore();
  });
});
