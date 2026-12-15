import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { McpToolError, withCallSignal } from '@chrischall/mcp-utils';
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

  it.each(['', 'null'])('gives {} for an empty reply (%j)', async (body) => {
    stubFetch(async () => new Response(body, { status: 200, statusText: 'OK' }));
    await expect(new InkClient().post('/hello')).resolves.toEqual({});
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

describe('InkClient reply size', () => {
  const MIB = 1024 * 1024;

  /** A 200 whose body sends `chunk` until it is cancelled or `count` are sent. */
  function streamed(chunk: Uint8Array, count: number, headers: Record<string, string> = {}) {
    const seen = { sent: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (seen.sent === count) return c.close();
        seen.sent++;
        c.enqueue(chunk);
      },
      cancel() {
        seen.cancelled = true;
      },
    });
    return { seen, response: new Response(body, { status: 200, headers }) };
  }

  it.each([
    ['no content-length', {}],
    ['a content-length that is too low', { 'content-length': '10' }],
  ])('stops reading an oversized reply with %s, and names the endpoint', async (_, headers) => {
    const { seen, response } = streamed(new Uint8Array(MIB).fill(32), 64, headers);
    stubFetch(async () => response);
    const err = await new InkClient().get('/category/list').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpToolError);
    expect(err).toMatchObject({ kind: 'too_large', message: expect.stringMatching(/GET \/category\/list.*16 MiB/) });
    expect((err as McpToolError).hint).toMatch(/may still have/);
    expect((err as Error).message).not.toContain('uid');
    expect(seen.cancelled).toBe(true);
    expect(seen.sent).toBeLessThan(20);
  });

  it('reads a reply several times the size of the category list, split inside a character', async () => {
    const text = JSON.stringify({ success: true, pad: 'é'.repeat(2 * MIB) });
    const bytes = new TextEncoder().encode(text);
    const cut = text.indexOf('é') + 1;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, cut));
        c.enqueue(bytes.slice(cut));
        c.close();
      },
    });
    stubFetch(async () => new Response(body));
    const reply = await new InkClient().get<{ pad: string }>('/category/list');
    expect(reply.pad === 'é'.repeat(2 * MIB)).toBe(true);
  });

  it('times out a reply whose body stalls, and says how to allow longer', async () => {
    process.env.INK_REQUEST_TIMEOUT_MS = '30';
    stubFetch(async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([123])) })));
    await expect(new InkClient().post('/hello')).rejects.toMatchObject({
      kind: 'timeout',
      message: 'Ink Cards API request timed out after 30ms: POST /hello',
      hint: expect.stringContaining('INK_REQUEST_TIMEOUT_MS'),
    });
  });

  it('stops when the caller cancels while the body is being read, with the caller\'s reason', async () => {
    const caller = new AbortController();
    const reason = new Error('the user cancelled');
    stubFetch(async () => {
      setTimeout(() => caller.abort(reason), 5);
      return new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([123])) }));
    });
    await expect(withCallSignal(caller.signal, () => new InkClient().post('/hello'))).rejects.toBe(reason);
  });

  it('reports a redirect as an error and does not follow it', async () => {
    stubFetch(async () => new Response(null, { status: 302, headers: { location: 'https://example.com/' } }));
    await expect(new InkClient().post('/hello')).rejects.toMatchObject({ name: 'InkApiError', status: 302 });
    expect(lastFetch!.init.redirect).toBe('manual');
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
