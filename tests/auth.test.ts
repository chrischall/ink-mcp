import { describe, it, expect, vi, afterEach } from 'vitest';
import { createTestHarness } from '@chrischall/mcp-utils/test';
import { registerAuthTools } from '../src/tools/auth.js';
import type { InkClient } from '../src/client.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ink_begin tool', () => {
  it('registers the tool', async () => {
    const client = { login: vi.fn() } as unknown as InkClient;
    const h = await createTestHarness((s) => registerAuthTools(s, client));
    expect((await h.listTools()).map((t) => t.name)).toContain('ink_begin');
    await h.close();
  });

  it('makes NO network / client.login call and returns a confirmation', async () => {
    const login = vi.fn();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const client = { login } as unknown as InkClient;
    const h = await createTestHarness((s) => registerAuthTools(s, client));
    const res = await h.callTool('ink_begin', { email: 'me@example.com', password: 'hunter2' });
    expect(res.isError).toBeFalsy();
    expect(login).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(text).toMatch(/completing sign-in/i);
    // It must never echo the collected password back.
    expect(text).not.toContain('hunter2');
    await h.close();
  });

  it('rejects an empty email or password (schema min length)', async () => {
    const client = { login: vi.fn() } as unknown as InkClient;
    const h = await createTestHarness((s) => registerAuthTools(s, client));
    const empty = await h
      .callTool('ink_begin', { email: '', password: 'hunter2' })
      .then((r) => Boolean(r.isError))
      .catch(() => true);
    expect(empty).toBe(true);
    await h.close();
  });
});

describe('ink_login tool', () => {
  it('registers the tool', async () => {
    const client = { login: vi.fn() } as unknown as InkClient;
    const h = await createTestHarness((s) => registerAuthTools(s, client));
    expect((await h.listTools()).map((t) => t.name)).toContain('ink_login');
    await h.close();
  });

  it('mints a session and returns ONLY { uid, device_id } (the capture blob)', async () => {
    const login = vi.fn(async () => ({ uid: 'MINTED_UID', device_id: 'MINTED_DEV' }));
    const client = { login } as unknown as InkClient;
    const h = await createTestHarness((s) => registerAuthTools(s, client));
    const res = await h.callTool('ink_login', { email: 'me@example.com', password: 'hunter2' });
    expect(res.isError).toBeFalsy();
    expect(login).toHaveBeenCalledWith('me@example.com', 'hunter2');
    // The text result is EXACTLY the principal JSON, so the hosted flow's
    // no-path capture persists {uid, device_id} verbatim into INK_PRINCIPAL.
    const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(JSON.parse(text)).toEqual({ uid: 'MINTED_UID', device_id: 'MINTED_DEV' });
    await h.close();
  });
});
