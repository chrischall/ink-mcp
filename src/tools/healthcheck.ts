import { McpServer } from '@modelcontextprotocol/server';
import { McpToolError } from '@chrischall/mcp-utils';
import { registerCredentialHealthcheckTool } from '@chrischall/mcp-utils/healthcheck';
import { InkApiError, isSessionRejection, type InkClient } from '../client.js';
import { isNoCredentialError } from '../config.js';

/**
 * `ink_healthcheck` — the one call that answers "is this connector working?".
 *
 * It resolves the credential exactly as the real tools do (env → signer load)
 * and then exercises it with `POST /hello`, the app's own cheap boot handshake.
 * A pass means the signing keys loaded, a credential is present, and Ink says
 * that session is signed in (`client.checkSession`, not just a 200).
 *
 * `no_credential` is distinguished from every other failure: nothing
 * configured (no stored principal and no email/password to mint one) earns
 * that arm and its "set these" advice, while a loaded-but-rejected session
 * keeps its own message rather than being told to set variables already set.
 */
export function registerHealthcheckTools(server: McpServer, client: InkClient): void {
  registerCredentialHealthcheckTool({
    server,
    prefix: 'ink',
    hostLabel: 'api-us.freeprintscards.com',
    probePath: 'hello',
    resolveCredential: async () => {
      try {
        return client.credentialStatus();
      } catch (e) {
        if (isNoCredentialError(e)) return { source: null };
        throw e;
      }
    },
    probeFn: () => client.checkSession(),
    // Classified by TYPE, never by matching message text. Without this, every
    // resolver/probe throw falls back to the no_credential arm — telling someone
    // to set variables that are already set.
    classifyThrown: (err: unknown) => {
      // A 401/403, or an envelope `success:false` (surfaced as status 200), on
      // the authenticated /hello probe means the session was rejected.
      if (isSessionRejection(err)) return { kind: 'credential_rejected' };
      if (err instanceof InkApiError) return { kind: 'http', hint: err.message };
      // A refused sign-in, unusable signing keys, a corrupt INK_PRINCIPAL: each
      // carries its own kind and the fix for it.
      if (err instanceof McpToolError && err.kind && err.hint) return { kind: err.kind, hint: err.hint };
      return undefined;
    },
    hints: {
      no_credential:
        'No Ink Cards credential configured. Set INK_EMAIL and INK_PASSWORD to onboard — they ' +
        'mint a uid + device_id, and the password is never stored — or set a previously-minted ' +
        'INK_UID and INK_DEVICE_ID directly. Keep all of these out of git.',
      credential_rejected:
        'Ink Cards rejected the credential (uid + device_id), and retrying will not fix it. ' +
        'If you set INK_UID + INK_DEVICE_ID, or INK_PRINCIPAL, the server never replaces that session: ' +
        'reconnect a hosted connector, or remove those and set INK_EMAIL + INK_PASSWORD. If the server ' +
        'signed in with INK_EMAIL + INK_PASSWORD itself, restart it to sign in once more.',
    },
  });
}
