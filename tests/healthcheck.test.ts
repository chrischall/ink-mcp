import { describe, it, expect, vi } from 'vitest';
import { createTestHarness, parseToolResult } from '@chrischall/mcp-utils/test';
import { registerHealthcheckTools } from '../src/tools/healthcheck.js';
import { InkApiError, InkClient } from '../src/client.js';
import { NoCredentialError, getSignerKeys } from '../src/config.js';
import { LoginRejectedError } from '../src/client.js';
import { Signer } from '../src/signer.js';

describe('ink_healthcheck', () => {
  it('registers the tool', async () => {
    const client = { credentialStatus: vi.fn(), checkSession: vi.fn() } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    expect((await h.listTools()).map((t) => t.name)).toContain('ink_healthcheck');
    await h.close();
  });

  it('passes when the credential resolves and the probe succeeds', async () => {
    const client = {
      credentialStatus: () => ({ source: 'env' as const, detail: { app_build: '8214' } }),
      checkSession: vi.fn(async () => undefined),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    const res = await h.callTool('ink_healthcheck');
    expect(res.isError).toBeFalsy();
    expect(JSON.stringify(res)).toMatch(/env/);
    expect((client.checkSession as ReturnType<typeof vi.fn>)).toHaveBeenCalledOnce();
    await h.close();
  });

  it('is not ok when Ink answers /hello but the session is not signed in', async () => {
    process.env.INK_SIGN_KEY = 'ink_sign_key_8214abc';
    process.env.INK_SIGNV2_KEY = 'ink_signv2_key_0123456789abcdefghij_xyz_';
    process.env.INK_UID = 'GIVEN';
    process.env.INK_DEVICE_ID = 'D';
    vi.stubGlobal('fetch', async () => new Response('{"result":"ok","success":true,"is_authenticated":false}'));
    try {
      const h = await createTestHarness((s) => registerHealthcheckTools(s, new InkClient()));
      const report = parseToolResult(await h.callTool('ink_healthcheck'));
      expect(report).toMatchObject({ ok: false });
      expect(JSON.stringify(report)).toMatch(/credential_rejected/);
      await h.close();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reports the no_credential arm when nothing is configured', async () => {
    const client = {
      credentialStatus: () => {
        throw new NoCredentialError('missing');
      },
      checkSession: vi.fn(),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    const res = await h.callTool('ink_healthcheck');
    expect(JSON.stringify(res)).toMatch(/No Ink Cards credential/);
    // The probe must not run when there is no credential to test.
    expect((client.checkSession as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    await h.close();
  });

  it('propagates a non-credential resolver error (not flattened to no_credential)', async () => {
    const client = {
      credentialStatus: () => {
        Signer.fromKeys('short', 'x');
        return { source: 'env' as const, detail: {} };
      },
      checkSession: vi.fn(),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    const res = await h.callTool('ink_healthcheck');
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/No Ink Cards credential/);
    expect(text).toMatch(/expected 20/);
    await h.close();
  });

  it('maps a rejected-session probe (envelope success:false → status 200) to credential_rejected', async () => {
    const client = {
      credentialStatus: () => ({ source: 'env' as const, detail: {} }),
      checkSession: vi.fn(async () => {
        throw new InkApiError(200, 'POST', '/hello', 'Ink Cards API refused POST /hello: bad session');
      }),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    const res = await h.callTool('ink_healthcheck');
    expect(JSON.stringify(res)).toMatch(/Ink Cards rejected the credential/);
    await h.close();
  });

  it('maps a 401 probe to credential_rejected', async () => {
    const client = {
      credentialStatus: () => ({ source: 'env' as const, detail: {} }),
      checkSession: vi.fn(async () => {
        throw new InkApiError(401, 'POST', '/hello', 'Ink Cards API error: 401 Unauthorized');
      }),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    expect(JSON.stringify(await h.callTool('ink_healthcheck'))).toMatch(/Ink Cards rejected the credential/);
    await h.close();
  });

  it('maps a 403 probe to credential_rejected', async () => {
    const client = {
      credentialStatus: () => ({ source: 'env' as const, detail: {} }),
      checkSession: vi.fn(async () => {
        throw new InkApiError(403, 'POST', '/hello', 'Ink Cards API error: 403 Forbidden');
      }),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    expect(JSON.stringify(await h.callTool('ink_healthcheck'))).toMatch(/Ink Cards rejected the credential/);
    await h.close();
  });

  it('maps a 5xx probe to the http arm, keeping the upstream message', async () => {
    const client = {
      credentialStatus: () => ({ source: 'env' as const, detail: {} }),
      checkSession: vi.fn(async () => {
        throw new InkApiError(500, 'POST', '/hello', 'Ink Cards API error: 500 Server Error');
      }),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    expect(JSON.stringify(await h.callTool('ink_healthcheck'))).toMatch(/500 Server Error/);
    await h.close();
  });

  it('falls back to no_credential for an unclassifiable resolver error', async () => {
    const client = {
      credentialStatus: () => {
        throw new Error('something weird happened');
      },
      checkSession: vi.fn(),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    expect(JSON.stringify(await h.callTool('ink_healthcheck'))).toMatch(/No Ink Cards credential/);
    await h.close();
  });

  it('handles a non-Error thrown value (String coercion branch)', async () => {
    const client = {
      credentialStatus: () => {
        // eslint-disable-next-line no-throw-literal
        throw 'a bare string, not an Error';
      },
      checkSession: vi.fn(),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    // Unclassifiable → no_credential fallback, and it must not have crashed.
    expect(JSON.stringify(await h.callTool('ink_healthcheck'))).toMatch(/No Ink Cards credential/);
    await h.close();
  });

  it('tells someone with one signing key to set both, not to set a credential', async () => {
    process.env.INK_SIGN_KEY = 'x'.repeat(20);
    const client = {
      credentialStatus: () => {
        getSignerKeys();
        return { source: 'env' as const, detail: {} };
      },
      checkSession: vi.fn(),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    const text = JSON.stringify(await h.callTool('ink_healthcheck'));
    expect(text).not.toMatch(/No Ink Cards credential/);
    expect(text).toMatch(/INK_SIGNV2_KEY/);
    await h.close();
  });

  it('reports a per-endpoint account-read probe in credential.detail', async () => {
    const client = {
      credentialStatus: () => ({ source: 'env' as const, detail: { app_build: '8214' } }),
      checkSession: vi.fn(async () => ({ is_authenticated: true })),
      post: vi.fn(async (path: string) => {
        if (path === '/order/list') throw new Error('upstream 500');
        if (path === '/search/suggest') throw 'a bare string'; // non-Error branch
        return { ok: true };
      }),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    const report = parseToolResult(await h.callTool('ink_healthcheck')) as any;
    expect(report.ok).toBe(true);
    const endpoints = report.credential.detail.account_endpoints;
    expect(endpoints['/user/info']).toBe('ok');
    expect(endpoints['/order/list']).toMatch(/upstream 500/);
    expect(endpoints['/search/suggest']).toBe('error'); // non-Error coerced
    expect(report.credential.detail.app_build).toBe('8214'); // existing detail kept
    await h.close();
  });

  it('reports a refused sign-in as credential_rejected with its own advice', async () => {
    const client = {
      credentialStatus: () => ({ source: 'env' as const, detail: {} }),
      checkSession: vi.fn(async () => {
        throw new LoginRejectedError('bad password');
      }),
    } as unknown as InkClient;
    const h = await createTestHarness((s) => registerHealthcheckTools(s, client));
    const text = JSON.stringify(await h.callTool('ink_healthcheck'));
    expect(text).toMatch(/credential_rejected/);
    expect(text).toMatch(/bad password/);
    expect(text).toMatch(/restart/);
    await h.close();
  });
});
