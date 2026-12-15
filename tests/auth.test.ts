import { describe, it, expect, vi, afterEach } from 'vitest';
import { registerAuthTools } from '../src/tools/auth.js';
import { callTool } from './_sign-in.js';

const credentials = { email: 'me@example.com', password: 'hunter2' };
const textOf = (res: { content: unknown }): string => (res.content as Array<{ text: string }>)[0]!.text;

afterEach(() => {
  vi.unstubAllGlobals();
});

it('ink_begin signs nothing in, sends nothing and never repeats the password', async () => {
  const login = vi.fn();
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  const res = await callTool(registerAuthTools, { login }, 'ink_begin', credentials);
  expect(res.isError).toBeFalsy();
  expect(login).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(textOf(res)).toMatch(/completing sign-in/i);
  expect(JSON.stringify(res)).not.toContain('hunter2');
});

it('ink_login signs in and returns ONLY { uid, device_id }', async () => {
  const login = vi.fn(async () => ({ uid: 'MINTED_UID', device_id: 'MINTED_DEV' }));
  const res = await callTool(registerAuthTools, { login }, 'ink_login', credentials);
  expect(res.isError).toBeFalsy();
  expect(login).toHaveBeenCalledWith('me@example.com', 'hunter2');
  // mcp-host stores this text verbatim as INK_PRINCIPAL.
  expect(JSON.parse(textOf(res))).toEqual({ uid: 'MINTED_UID', device_id: 'MINTED_DEV' });
});

describe.each(['ink_begin', 'ink_login'])('%s', (tool) => {
  it.each(['email', 'password'])('refuses an empty %s', async (field) => {
    const login = vi.fn();
    const res = await callTool(registerAuthTools, { login }, tool, { ...credentials, [field]: '' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain(field);
    expect(login).not.toHaveBeenCalled();
  });
});
