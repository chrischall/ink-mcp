import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InkClient } from '../src/client.js';

let calls: Array<{ url: URL; init: RequestInit }>;
let reply: () => Response;

beforeEach(() => {
  calls = [];
  reply = () => Response.json({ success: true, id: 77 });
  process.env.INK_SIGN_KEY = 'ink_sign_key_8214abc'; // 20
  process.env.INK_SIGNV2_KEY = 'ink_signv2_key_0123456789abcdefghij_xyz_'; // 40
  process.env.INK_UID = 'UID1';
  process.env.INK_DEVICE_ID = 'DEV1';
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
    calls.push({ url: new URL(url), init });
    return reply();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const photo = { bytes: new Uint8Array([1, 2, 3]), fileName: 'a.jpg', mimeType: 'image/jpeg', sha256: 'abc' };

describe('uploadPhoto', () => {
  it('sends the file as a form, with the query signed and no JSON content type', async () => {
    process.env.INK_DEBUG_LOG = 'true';
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await new InkClient().uploadPhoto(photo)).toBe('77');
    const { url, init } = calls[0]!;
    expect(url.pathname).toBe('/photo');
    expect(url.searchParams.get('sy_upload_identify')).toMatch(/^[0-9A-F-]{36}$/);
    const form = init.body as FormData;
    expect(Object.fromEntries([...form].filter(([k]) => k !== 'photo'))).toMatchObject({
      uid: 'UID1', is_app: 'true', photo_hash: 'abc', source: 'Local', profile: '0',
    });
    const file = form.get('photo') as File;
    expect([file.name, file.type, file.size]).toEqual(['a.jpg', 'image/jpeg', 3]);
    expect(init.headers).not.toHaveProperty('Content-Type');
    expect(log.mock.calls.flat().join('\n')).not.toContain('body:');
  });

  it('refuses a reply with no photo id', async () => {
    reply = () => Response.json({ success: true });
    await expect(new InkClient().uploadPhoto(photo)).rejects.toThrow(/returned no id/);
  });
});

it('signs a DELETE like a GET, with its parameters in the query', async () => {
  await new InkClient().delete('/cart', { item_id: 'i1' });
  const { url, init } = calls[0]!;
  expect([init.method, url.pathname, url.searchParams.get('item_id'), init.body]).toEqual(['DELETE', '/cart', 'i1', undefined]);
  expect((init.headers as Record<string, string>).signv2).toMatch(/^[0-9A-F]{64}$/);
});

describe('downloadImage', () => {
  const url = 'https://d49tagntq5l38.cloudfront.net/prod/x/front_preview.png?t=1';

  it('downloads from an Ink image host without signing or following redirects', async () => {
    reply = () => new Response(new Uint8Array([9, 9]));
    expect(await new InkClient().downloadImage(url)).toEqual(Buffer.from([9, 9]));
    expect(calls[0]!.init.redirect).toBe('error');
    expect(new Headers(calls[0]!.init.headers).has('sign')).toBe(false);
  });

  it('reports a failed download', async () => {
    reply = () => new Response('no', { status: 403 });
    await expect(new InkClient().downloadImage(url)).rejects.toThrow(/HTTP 403/);
  });

  it.each(['https://evil.example/x.png', 'http://d49tagntq5l38.cloudfront.net/x.png', ''])('refuses %j', async (bad) => {
    await expect(new InkClient().downloadImage(bad)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
