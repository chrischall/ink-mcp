// Shared by the tests that sign in: invented signing keys, a stand-in for Ink's
// sign-in endpoints that records every request, and a one-call tool harness.
import { afterEach, beforeEach, vi } from 'vitest';
import { createTestHarness } from '@chrischall/mcp-utils/test';
import type { McpServer } from '@modelcontextprotocol/server';
import type { InkClient } from '../src/client.js';

// Fakes of the right lengths (20 and 40), so a test can compute a signature itself.
export const SIGN_KEY = 'ink_sign_key_8214abc';
export const SIGNV2_KEY = 'ink_signv2_key_0123456789abcdefghij_xyz_';

export function useFakeKeys(): void {
  process.env.INK_SIGN_KEY = SIGN_KEY;
  process.env.INK_SIGNV2_KEY = SIGNV2_KEY;
}

/** Before each test: fake keys, an email + password to sign in with, and no recorded calls. */
export function setUpSignIn(): void {
  beforeEach(() => {
    calls.length = 0;
    useFakeKeys();
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'hunter2';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}

export type Call = { path: string; body: Record<string, unknown>; uid: string; headers: Record<string, string> };
export const calls: Call[] = [];
export const callsTo = (path: string): Call[] => calls.filter((c) => c.path === path);
export const count = (path: string): number => callsTo(path).length;

export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
export const refuse = (message?: string): Response => json({ result: 'error', success: false, message });

/** Answers a request; `n` is how many its path has had, this one included. */
type Responder = (call: Call, n: number) => Response | Promise<Response>;

/**
 * Stand in for Ink. `hello` is only the handshake that starts a sign-in (no uid
 * yet), which by default hands out UID-1, UID-2, and so on, so a second sign-in
 * shows in the uid of later requests. A `/hello` that checks a session goes to `other`.
 */
export function stubInk(routes: { hello?: Responder; login?: Responder; other?: Responder } = {}): void {
  let minted = 0;
  const hello = routes.hello ?? (() => json({ success: true, uid: `UID-${++minted}` }));
  const login = routes.login ?? (() => json({ success: true }));
  const other = routes.other ?? (() => json({ result: 'ok', success: true }));
  vi.stubGlobal('fetch', async (address: string, init: RequestInit) => {
    const url = new URL(address);
    const body = init.body ? (JSON.parse(init.body as string) as Call['body']) : {};
    const uid = String(body.uid ?? url.searchParams.get('uid'));
    const call = { path: url.pathname, body, uid, headers: init.headers as Call['headers'] };
    calls.push(call);
    const respond = call.path === '/user/login' ? login : call.path === '/hello' && uid === '' ? hello : other;
    return respond(call, count(call.path));
  });
}

/** The error a promise rejects with; fails the test if it resolves. */
export async function failure(p: Promise<unknown>): Promise<Error> {
  try {
    await p;
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected a rejection, but the promise resolved');
}

/** Call one tool on a fresh server that has only `register`'s tools. */
export async function callTool(
  register: (server: McpServer, client: InkClient) => void,
  client: object,
  name: string,
  args: object = {},
) {
  const h = await createTestHarness((s) => register(s, client as InkClient));
  try {
    return await h.callTool(name, { ...args });
  } finally {
    await h.close();
  }
}
