import { describe, it, expect } from 'vitest';
import {
  baseParams,
  assertInkUrl,
  BASE_URL,
  APP,
  DEFAULT_OSVERSION,
  DEFAULT_DEVICE_TYPE,
  type InkCredential,
} from '../src/protocol.js';

const cred: InkCredential = { uid: 'UID1', sessionKey: '1:2:3:deadbeef', deviceId: 'DEV1' };

describe('baseParams', () => {
  it('carries the install constants and the credential (GET → is_app=1)', () => {
    const p = baseParams(cred, '1');
    expect(p.app).toBe(APP);
    expect(p.platform).toBe('iOS');
    expect(p.appversion).toBe('70.19.2');
    expect(p.version_number).toBe('8214');
    expect(p.uid).toBe('UID1');
    expect(p.session_key).toBe('1:2:3:deadbeef');
    expect(p.device_id).toBe('DEV1');
    expect(p.is_app).toBe('1');
    expect(p.osversion).toBe(DEFAULT_OSVERSION);
    expect(p.type).toBe(DEFAULT_DEVICE_TYPE);
  });

  it('uses is_app=true for the POST body', () => {
    expect(baseParams(cred, 'true').is_app).toBe('true');
  });

  it('omits optional params when unset', () => {
    const p = baseParams(cred, '1');
    expect(p.ux_key).toBeUndefined();
    expect(p.amp_device_id).toBeUndefined();
    expect(p.special_codes).toBeUndefined();
  });

  it('omits session_key for a minted principal that has none', () => {
    const p = baseParams({ uid: 'UID1', deviceId: 'DEV1' }, '1');
    expect('session_key' in p).toBe(false);
    expect(p.uid).toBe('UID1');
    expect(p.device_id).toBe('DEV1');
  });

  it('includes session_key only when the credential carries one', () => {
    expect(baseParams(cred, '1').session_key).toBe('1:2:3:deadbeef');
  });

  it('includes optional params and device overrides when set', () => {
    const p = baseParams(
      { ...cred, uxKey: 'UX', ampDeviceId: 'AMP', specialCodes: 'PROMO', osversion: 'iOS 1', deviceType: 'iPhone' },
      '1',
    );
    expect(p.ux_key).toBe('UX');
    expect(p.amp_device_id).toBe('AMP');
    expect(p.special_codes).toBe('PROMO');
    expect(p.osversion).toBe('iOS 1');
    expect(p.type).toBe('iPhone');
  });
});

describe('assertInkUrl', () => {
  it('accepts the allowed host', () => {
    expect(() => assertInkUrl(`${BASE_URL}/category/list`)).not.toThrow();
  });

  it('refuses any other host', () => {
    expect(() => assertInkUrl('https://evil.example.com/category/list')).toThrow(/non-Ink host/);
  });

  it('refuses a malformed URL', () => {
    expect(() => assertInkUrl('not a url')).toThrow(/malformed request URL/);
  });
});
