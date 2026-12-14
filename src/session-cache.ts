import {
  createEnvSessionCache,
  credentialBinding,
  reportCacheWriteFailure as cacheWriteReporter,
  type SyncStatePersistence,
} from '@chrischall/mcp-utils/session';

/** The minted principal client.login hands back — the stored auth material. */
export interface MintedPrincipal {
  uid: string;
  device_id: string;
}

function validate(raw: unknown): MintedPrincipal | null {
  if (raw === null || typeof raw !== 'object') return null;
  const { uid, device_id } = raw as Partial<Record<keyof MintedPrincipal, unknown>>;
  if (typeof uid !== 'string' || !uid || typeof device_id !== 'string' || !device_id) return null;
  return { uid, device_id };
}

/**
 * Where a session minted from INK_EMAIL + INK_PASSWORD is kept between runs, or
 * `null` when INK_SESSION_CACHE is off. Without it every restart registers
 * another device on the account.
 *
 * The file is INK_SESSION_FILE, else `<MCP_DATA_DIR|HOME>/.ink-mcp/session.json`,
 * written 0600. It is bound to a salted digest of the EMAIL only: the password
 * is deliberately left out, because the promise is that no trace of it is ever
 * written. A hosted install never gets here — it runs from INK_PRINCIPAL.
 */
export function createSessionCache(email: string): SyncStatePersistence<MintedPrincipal> | null {
  return createEnvSessionCache<MintedPrincipal>({
    envPrefix: 'INK',
    subdir: '.ink-mcp',
    boundTo: credentialBinding('ink-login', email),
    validate,
  });
}

/** Reports a failed cache write on stderr; never fatal, the session is re-mintable. */
export const reportCacheWriteFailure = cacheWriteReporter('ink-mcp', {
  consequence: 'sign in again and register another device',
});
