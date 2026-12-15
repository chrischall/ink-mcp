import { describe, it, expect } from 'vitest';
import {
  isSensitiveName,
  isMediaUrl,
  sanitizeDeep,
  redactSensitiveDeep,
  dropPaymentDeep,
  stripEnvelope,
} from '../src/sanitize.js';

describe('isSensitiveName', () => {
  it('drops credential-shaped names', () => {
    for (const n of [
      'api_protection_debug_secret',
      'sdk_app_keys',
      'client_facebook_ahsdk_id',
      'kount_merchant_id',
      'braze_api_key',
      'auth_token',
      'user_password',
      'merchant_account',
      'user_ids_that_can_refund_giftcards',
      'braze_jwt',
      'auto_login_hash',
    ])
      expect(isSensitiveName(n), n).toBe(true);
  });

  it('keeps ordinary catalog ids and plain fields', () => {
    for (const n of [
      'id',
      'product_id',
      'category_id',
      'subproduct_id',
      'group_type_id',
      'event_type_id',
      'title',
      'price',
      'keywords',
      'search_enabled',
      'photo_slot_count',
    ])
      expect(isSensitiveName(n), n).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(isSensitiveName('SDK_APP_KEYS')).toBe(true);
    expect(isSensitiveName('Product_Id')).toBe(false);
  });
});

describe('isMediaUrl', () => {
  it('matches by extension', () => {
    for (const u of [
      'https://example.com/a.jpg',
      'http://x/y.PNG',
      'https://s/t.webp?v=2',
      'https://s/clip.mp4',
      'https://s/clip.mov#t=1',
    ])
      expect(isMediaUrl(u), u).toBe(true);
  });

  it('matches by media host', () => {
    for (const u of [
      'https://cdn.freeprintscards.com/x',
      'https://preview-us.example.com/x',
      'https://content.example.com/x',
    ])
      expect(isMediaUrl(u), u).toBe(true);
  });

  it('leaves non-media URLs and non-URLs alone', () => {
    for (const u of [
      'https://example.com/privacy',
      'https://api-us.freeprintscards.com/hello',
      'birthday',
      '12',
      'not a url',
    ])
      expect(isMediaUrl(u), u).toBe(false);
  });
});

describe('sanitizeDeep', () => {
  it('drops sensitive keys and media URLs at the top level', () => {
    expect(
      sanitizeDeep({
        title: 'Birthday',
        thumb_url: 'https://cdn.example.com/a.jpg',
        sdk_app_keys: 'secret',
        product_id: 7,
      }),
    ).toEqual({ title: 'Birthday', product_id: 7 });
  });

  it('parses a JSON-encoded string value and redacts inside it', () => {
    const data = {
      calendar_reminder_config: '{"keywords":"birthday","preview_url":"https://preview-x/y.jpg"}',
      legal_urls: '{"privacy_url":"https://example.com/privacy","kount_merchant_id":"m-123"}',
    };
    expect(sanitizeDeep(data)).toEqual({
      calendar_reminder_config: { keywords: 'birthday' },
      legal_urls: { privacy_url: 'https://example.com/privacy' },
    });
  });

  it('reaches media URLs and secrets nested in arrays and objects', () => {
    const data = {
      sections: [
        { name: 'A', image: 'https://cdn.x/a.png', client_key: 'leak' },
        { name: 'B', images: ['https://x/1.jpg', 'https://example.com/ok'] },
      ],
    };
    expect(sanitizeDeep(data)).toEqual({
      sections: [{ name: 'A' }, { name: 'B', images: ['https://example.com/ok'] }],
    });
  });

  it('keeps ordinary strings, scalars and malformed JSON verbatim', () => {
    const data = { a: 'plain', b: 3, c: true, d: null, e: '{not json', f: '[1,2,3]' };
    expect(sanitizeDeep(data)).toEqual({ a: 'plain', b: 3, c: true, d: null, e: '{not json', f: [1, 2, 3] });
  });

  it('returns undefined for a top-level media URL string', () => {
    expect(sanitizeDeep('https://cdn.x/a.jpg')).toBeUndefined();
  });
});

describe('redactSensitiveDeep (full app-settings view)', () => {
  it('drops the account code', () => {
    expect(redactSensitiveDeep({ user_unique_code: 'x', profile: { unique_code: 'x', name: 'A' } })).toEqual({ profile: { name: 'A' } });
  });

  it('drops secrets but keeps media URLs', () => {
    const data = {
      logo_url: 'https://cdn.example.com/logo.png',
      drawer_shop_ui: '{"banner":"https://cdn.x/b.jpg","sdk_app_keys":"s"}',
      api_protection_debug_secret: 'nope',
    };
    expect(redactSensitiveDeep(data)).toEqual({
      logo_url: 'https://cdn.example.com/logo.png',
      drawer_shop_ui: { banner: 'https://cdn.x/b.jpg' },
    });
  });
});

describe('dropPaymentDeep (full order views)', () => {
  it('drops the payment fields and thread_key at every depth, and the description that repeats them', () => {
    const payment = { method: 'Card', Card_Type: 'Visa', last_4: '4242', description: 'Visa - 4242' };
    expect(dropPaymentDeep({ thread_key: 'T', orders: [{ description: 'A card', details: { payment } }] })).toEqual({
      orders: [{ description: 'A card', details: { payment: { method: 'Card' } } }],
    });
  });

  it('keeps every id, media URL, key-like name and empty value', () => {
    const data = { user_id: 1, photo_id: 2, merchant_key: 'k', url: 'https://cdn.x/a.jpg', none: null, list: [], on: false };
    expect(dropPaymentDeep(data)).toEqual(data);
  });

  it('reaches inside JSON strings, nested ones too, and leaves them strings', () => {
    const inner = JSON.stringify({ last_4: '4242', item_id: 3 });
    expect(dropPaymentDeep({ a: JSON.stringify([{ inner }]) })).toEqual({
      a: JSON.stringify([{ inner: JSON.stringify({ item_id: 3 }) }]),
    });
  });

  it('leaves a string with nothing to drop exactly as it was', () => {
    const data = { a: '{ "item_id": 12345678901234567890 }', b: '{not json', c: 'last_4' };
    expect(dropPaymentDeep(data)).toEqual(data);
  });
});

describe('payment fields in the compact view', () => {
  it('are dropped by name', () => {
    expect(sanitizeDeep({ payment: { method: 'Card', card_type: 'Visa', last_4: '4242' } })).toEqual({ payment: { method: 'Card' } });
  });
});

describe('stripEnvelope', () => {
  it('drops thread_key and the success triplet on success', () => {
    expect(
      stripEnvelope({ success: true, result: 'ok', message: 'Success', thread_key: 'abc', rows: [1] }),
    ).toEqual({ rows: [1] });
  });

  it('drops thread_key but keeps a non-success envelope visible', () => {
    expect(stripEnvelope({ success: false, message: 'bad', thread_key: 'abc', rows: [] })).toEqual({
      success: false,
      message: 'bad',
      rows: [],
    });
  });

  it('passes non-objects through', () => {
    expect(stripEnvelope([1, 2])).toEqual([1, 2]);
    expect(stripEnvelope(null)).toBeNull();
  });
});
