import { describe, it, expect } from 'vitest';
import {
  getStoredCredential,
  getLoginCredentials,
  getSignerKeys,
  hasCredential,
  getRequestTimeoutMs,
  isDebugLog,
  isNoCredentialError,
  noCredentialError,
  NoCredentialError,
} from '../src/config.js';

function setStored(): void {
  process.env.INK_UID = 'UID1';
  process.env.INK_DEVICE_ID = 'DEV1';
}

describe('getStoredCredential', () => {
  it('returns undefined when nothing is configured', () => {
    expect(getStoredCredential()).toBeUndefined();
  });

  it('resolves INK_UID + INK_DEVICE_ID (no session_key required)', () => {
    setStored();
    expect(getStoredCredential()).toEqual({ uid: 'UID1', deviceId: 'DEV1' });
  });

  it('returns undefined on a half-set direct pair (device_id missing)', () => {
    process.env.INK_UID = 'UID1';
    expect(getStoredCredential()).toBeUndefined();
  });

  it('returns undefined on a half-set direct pair (uid missing)', () => {
    process.env.INK_DEVICE_ID = 'DEV1';
    expect(getStoredCredential()).toBeUndefined();
  });

  it('includes optional params (and a captured session_key) when set', () => {
    setStored();
    process.env.INK_SESSION_KEY = '1:2:3:deadbeef';
    process.env.INK_UX_KEY = 'UX';
    process.env.INK_AMP_DEVICE_ID = 'AMP';
    process.env.INK_OSVERSION = 'iOS 1';
    process.env.INK_DEVICE_TYPE = 'iPhone';
    process.env.INK_SPECIAL_CODES = 'PROMO';
    expect(getStoredCredential()).toEqual({
      uid: 'UID1',
      deviceId: 'DEV1',
      sessionKey: '1:2:3:deadbeef',
      uxKey: 'UX',
      ampDeviceId: 'AMP',
      osversion: 'iOS 1',
      deviceType: 'iPhone',
      specialCodes: 'PROMO',
    });
  });

  it('decodes INK_PRINCIPAL (the hosted capture blob)', () => {
    process.env.INK_PRINCIPAL = JSON.stringify({ uid: 'HOSTED_UID', device_id: 'HOSTED_DEV' });
    expect(getStoredCredential()).toEqual({ uid: 'HOSTED_UID', deviceId: 'HOSTED_DEV' });
  });

  it('INK_PRINCIPAL takes precedence over the direct pair, and layers optionals', () => {
    setStored();
    process.env.INK_OSVERSION = 'iOS 2';
    process.env.INK_PRINCIPAL = JSON.stringify({ uid: 'P_UID', device_id: 'P_DEV' });
    expect(getStoredCredential()).toEqual({ uid: 'P_UID', deviceId: 'P_DEV', osversion: 'iOS 2' });
  });

  it('throws a clear error on malformed INK_PRINCIPAL JSON', () => {
    process.env.INK_PRINCIPAL = 'not json';
    expect(() => getStoredCredential()).toThrow(/INK_PRINCIPAL is not valid JSON/);
  });

  it('throws when INK_PRINCIPAL lacks a string uid or device_id', () => {
    process.env.INK_PRINCIPAL = JSON.stringify({ uid: 'only-uid' });
    expect(() => getStoredCredential()).toThrow(/missing a string "uid" or "device_id"/);
  });

  it('throws when INK_PRINCIPAL parses to a non-object (a bare number)', () => {
    process.env.INK_PRINCIPAL = '5';
    expect(() => getStoredCredential()).toThrow(/missing a string "uid" or "device_id"/);
  });

  it('never echoes a value in the malformed-principal error', () => {
    process.env.INK_PRINCIPAL = JSON.stringify({ uid: 'super-secret-uid', device_id: 123 });
    try {
      getStoredCredential();
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as Error).message).not.toMatch(/super-secret-uid/);
    }
  });
});

describe('getLoginCredentials', () => {
  it('returns undefined when neither is set', () => {
    expect(getLoginCredentials()).toBeUndefined();
  });

  it('returns both when both are set', () => {
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'hunter2';
    expect(getLoginCredentials()).toEqual({ email: 'me@example.com', password: 'hunter2' });
  });

  it('throws both-or-neither when only INK_EMAIL is set', () => {
    process.env.INK_EMAIL = 'me@example.com';
    expect(() => getLoginCredentials()).toThrow(/INK_PASSWORD is missing/);
  });

  it('throws both-or-neither when only INK_PASSWORD is set', () => {
    process.env.INK_PASSWORD = 'hunter2';
    expect(() => getLoginCredentials()).toThrow(/INK_EMAIL is missing/);
  });

  it('never echoes the password in the both-or-neither error', () => {
    process.env.INK_PASSWORD = 'top-secret-password';
    try {
      getLoginCredentials();
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as Error).message).not.toMatch(/top-secret-password/);
    }
  });
});

describe('hasCredential', () => {
  it('false with nothing set', () => {
    expect(hasCredential()).toBe(false);
  });
  it('true with a stored principal', () => {
    setStored();
    expect(hasCredential()).toBe(true);
  });
  it('true with only email + password (the mint path)', () => {
    process.env.INK_EMAIL = 'me@example.com';
    process.env.INK_PASSWORD = 'hunter2';
    expect(hasCredential()).toBe(true);
  });
  it('true (not a bare no_credential) when INK_PRINCIPAL is corrupt', () => {
    process.env.INK_PRINCIPAL = 'not json';
    expect(hasCredential()).toBe(true);
  });
  it('false when only one of INK_EMAIL / INK_PASSWORD is set', () => {
    process.env.INK_EMAIL = 'me@example.com';
    expect(hasCredential()).toBe(false);
  });
});

describe('noCredentialError / isNoCredentialError', () => {
  it('noCredentialError names both onboarding routes', () => {
    const e = noCredentialError();
    expect(e).toBeInstanceOf(NoCredentialError);
    expect(e.message).toMatch(/INK_EMAIL/);
    expect(e.message).toMatch(/INK_PASSWORD/);
    expect(e.message).toMatch(/INK_UID/);
    expect(e.message).toMatch(/INK_DEVICE_ID/);
  });
  it('isNoCredentialError narrows only NoCredentialError', () => {
    expect(isNoCredentialError(new NoCredentialError('x'))).toBe(true);
    expect(isNoCredentialError(new Error('x'))).toBe(false);
  });
});

describe('getSignerKeys', () => {
  it('returns both keys when both are set', () => {
    process.env.INK_SIGN_KEY = 'x'.repeat(20);
    process.env.INK_SIGNV2_KEY = 'y'.repeat(40);
    expect(getSignerKeys()).toEqual({ keySign: 'x'.repeat(20), keyV2: 'y'.repeat(40) });
  });

  it('throws a typed error whose hint names both keys when neither is set', () => {
    expect(() => getSignerKeys()).toThrow(
      expect.objectContaining({
        name: 'SignerKeyError',
        message: expect.stringContaining('INK_SIGN_KEY is missing'),
        hint: expect.stringContaining('INK_SIGN_KEY and INK_SIGNV2_KEY'),
      }),
    );
  });

  it('throws when only INK_SIGN_KEY is set', () => {
    process.env.INK_SIGN_KEY = 'x'.repeat(20);
    expect(() => getSignerKeys()).toThrow(/INK_SIGNV2_KEY is missing/);
  });

  it('throws when only INK_SIGNV2_KEY is set', () => {
    process.env.INK_SIGNV2_KEY = 'y'.repeat(40);
    expect(() => getSignerKeys()).toThrow(/INK_SIGN_KEY is missing/);
  });

  it('never echoes a key value in the error', () => {
    process.env.INK_SIGN_KEY = 'super-secret-sign-key';
    try {
      getSignerKeys();
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as Error).message).not.toMatch(/super-secret-sign-key/);
    }
  });

  it('is not a NoCredentialError', () => {
    process.env.INK_SIGN_KEY = 'x'.repeat(20);
    try {
      getSignerKeys();
      throw new Error('should have thrown');
    } catch (e) {
      expect(isNoCredentialError(e)).toBe(false);
    }
  });
});

describe('getRequestTimeoutMs', () => {
  it('defaults to 30000', () => {
    expect(getRequestTimeoutMs()).toBe(30_000);
  });
  it('honours a valid override', () => {
    process.env.INK_REQUEST_TIMEOUT_MS = '5000';
    expect(getRequestTimeoutMs()).toBe(5000);
  });
  it('falls back to the default when a timer could not hold it', () => {
    process.env.INK_REQUEST_TIMEOUT_MS = '3000000000';
    expect(getRequestTimeoutMs()).toBe(30_000);
  });
  it('falls back to the default on junk', () => {
    process.env.INK_REQUEST_TIMEOUT_MS = 'nope';
    expect(getRequestTimeoutMs()).toBe(30_000);
  });
});

describe('isDebugLog', () => {
  it('off by default, on when truthy', () => {
    expect(isDebugLog()).toBe(false);
    process.env.INK_DEBUG_LOG = 'true';
    expect(isDebugLog()).toBe(true);
  });
});
