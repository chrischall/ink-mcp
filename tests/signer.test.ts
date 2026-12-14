import { describe, it, expect } from 'vitest';
import { Signer, SignerKeyError, canonicalQuery } from '../src/signer.js';

describe('canonicalQuery', () => {
  it('is empty for an absent or empty query (the POST case)', () => {
    expect(canonicalQuery()).toBe('');
    expect(canonicalQuery('')).toBe('');
    expect(canonicalQuery({})).toBe('');
  });

  it('sorts by key and concatenates k+v with no separators', () => {
    expect(canonicalQuery({ b: '2', a: '1' })).toBe('a1b2');
  });

  it('URL-decodes values (dict input, percent-encoded)', () => {
    expect(canonicalQuery([['b', '2'], ['a', '1%20x']])).toBe('a1 xb2');
  });

  it('decodes a raw query string once', () => {
    expect(canonicalQuery('b=2&a=1%20x')).toBe('a1 xb2');
  });

  it('passes a malformed percent-escape through unchanged', () => {
    expect(canonicalQuery([['a', '100%']])).toBe('a100%');
  });

  it('breaks ties on duplicate keys by value', () => {
    expect(canonicalQuery([['a', '2'], ['a', '1']])).toBe('a1a2');
    expect(canonicalQuery([['a', '1'], ['a', '2']])).toBe('a1a2');
    // Equal key AND value exercises the zero branch of the comparator.
    expect(canonicalQuery([['a', '1'], ['a', '1']])).toBe('a1a1');
  });
});

describe('Signer (synthetic build-8214-shaped keys, pinned HMAC vectors)', () => {
  // Keys chosen to the exact decoded lengths of build 8214 (20 / 40), so the
  // Signer constructs cleanly. Expected HMACs computed independently (python
  // hmac) and pinned, so the test is not circular with the implementation.
  const SIGN_KEY = 'ink_sign_key_8214abc'; // 20 chars
  const V2_KEY = 'ink_signv2_key_0123456789abcdefghij_xyz_'; // 40 chars
  const SIGN_VEC = 'F14ED63A372BBD520E2B6112972A149D3715FE46A368BA056FAEAACF9833E792';
  const SIGNV2_Q_VEC = '282C587E9B87EC83C5F7FAEFE640697E0B43B1FAA50146066324AE756D92D7BB';
  const SIGNV2_EMPTY_VEC = 'DFD5011BEA352B6B185D2BD0F0DD40697C31514787884CFA0EFE5F9B97556116';

  function signer(): Signer {
    return Signer.fromKeys(SIGN_KEY, V2_KEY);
  }

  it('keeps both keys as given', () => {
    const s = signer();
    expect(s.keySign).toBe(SIGN_KEY);
    expect(s.keyV2).toBe(V2_KEY);
  });

  it('sign() is HMAC-SHA256 upper over app/uid/timestamp (pinned vector)', () => {
    expect(signer().sign('ink_ios', 'ABC123', '1700000000000')).toBe(SIGN_VEC);
  });

  it('signv2() over a populated query (pinned vector)', () => {
    expect(signer().signv2([['b', '2'], ['a', '1%20x']])).toBe(SIGNV2_Q_VEC);
  });

  it('signv2() over an empty query is the POST constant (pinned vector)', () => {
    expect(signer().signv2()).toBe(SIGNV2_EMPTY_VEC);
    expect(signer().signv2('')).toBe(SIGNV2_EMPTY_VEC);
  });

  it('headers() bundles all three, with a supplied timestamp', () => {
    const h = signer().headers('ink_ios', 'ABC123', [['b', '2'], ['a', '1%20x']], '1700000000000');
    expect(h).toEqual({
      sign: SIGN_VEC,
      signv2: SIGNV2_Q_VEC,
      'sign-timestamp': '1700000000000',
    });
  });

  it('headers() defaults sign-timestamp to now (13-digit epoch ms)', () => {
    const h = signer().headers('ink_ios', 'ABC123');
    expect(h['sign-timestamp']).toMatch(/^\d{13}$/);
  });

  it('rejects a wrong-length key, naming the variable and the expected length', () => {
    expect(() => Signer.fromKeys('short', V2_KEY)).toThrow(/INK_SIGN_KEY is 5 chars, expected 20/);
    expect(() => Signer.fromKeys(SIGN_KEY, 'short')).toThrow(/INK_SIGNV2_KEY is 5 chars, expected 40/);
    expect(() => Signer.fromKeys('short', V2_KEY)).toThrow(SignerKeyError);
  });
});
