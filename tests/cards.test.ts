import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callConfirmed, confirmPreview, createTestHarness, parseToolResult, textOf } from '@chrischall/mcp-utils/test';
import type { InkClient } from '../src/client.js';
import { registerCardTools } from '../src/tools/cards.js';
import { jpeg, png, templatesReply } from './_cards.js';

const CARD = { category_id: 3, product_id: '12857', message: 'Happy birthday!\nLove, Ada' };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ink-photos-'));
  process.env.INK_UPLOAD_DIR = dir;
  writeFileSync(join(dir, 'a.jpg'), jpeg(1600, 900));
  writeFileSync(join(dir, 'b.jpg'), jpeg(1600, 900, 6));
  writeFileSync(join(dir, 'notes.txt'), 'hello');
});
afterEach(() => {
  delete process.env.INK_UPLOAD_DIR;
  rmSync(dir, { recursive: true, force: true });
});

interface Fake {
  bare?: boolean;
  tooLong?: boolean;
  cart?: Array<Record<string, unknown>> | null;
  lost?: boolean;
  brokenPreview?: boolean;
  emptyPreview?: boolean;
}

/** A stand-in for Ink that records every call in order. */
function fakeInk(o: Fake = {}) {
  const calls: Array<{ path: string; body?: Record<string, any> }> = [];
  let cart = o.cart === undefined ? [] : o.cart;
  const client = {
    async get(path: string) {
      calls.push({ path: `GET ${path}` });
      return cart === null ? {} : { items: cart };
    },
    async post(path: string, body: Record<string, any>) {
      calls.push({ path, body });
      if (path === '/product/list') return { products: [{ id: 12857, name: 'Breakdance Gpa' }] };
      if (path === '/design.uucd_templates') return templatesReply({ bareFront: o.bare });
      if (path === '/design.ink_make_text2') {
        const unlimited = JSON.parse(body.makeTextV2)[7].max_height === 9000;
        return { image: png(800, unlimited ? 900 : 300), size: o.tooLong ? 7.842 : 22.5, leading: 5.22, request_id: 'r' };
      }
      if (path === '/design.uucd_preview') {
        if (o.brokenPreview) throw new Error('PA generatePreviewExternal failed');
        if (o.emptyPreview) return null;
        return { preview_url: `https://preview.test/${body.side}` };
      }
      if (path === '/cart') {
        cart = o.lost ? [] : [{ item_id: 'i1', title: 'Breakdance Gpa', price: 450 }];
        return { item_id: 'i1' };
      }
      throw new Error(`unexpected ${path}`);
    },
    uploadPhoto: vi.fn(async (p: { fileName: string }) => {
      calls.push({ path: `upload ${p.fileName}` });
      return `id-${p.fileName}`;
    }),
    previewImage: vi.fn(async (url: string) => Buffer.from(url).toString('base64')),
  };
  return { client, calls, sent: (path: string) => calls.filter((c) => c.path === path) };
}

async function open(o?: Fake) {
  const ink = fakeInk(o);
  const h = await createTestHarness((s) => registerCardTools(s, ink.client as unknown as InkClient));
  return { ...ink, h };
}

const images = (r: unknown) => (r as { content: Array<{ type: string; data?: string }> }).content.filter((c) => c.type === 'image');
const shown = (r: unknown) => images(r).map((i) => Buffer.from(i.data!, 'base64').toString());

describe('ink_preview_message', () => {
  it("returns the message side as a picture, and what the card needs", async () => {
    const { h, sent, calls } = await open();
    const r = await h.callTool('ink_preview_message', CARD);
    expect(parseToolResult(r as never)).toEqual({
      card: 'Breakdance Gpa', format: 'flat', photo_slots: ['square, top left', 'tall, bottom right'], fits: true, font_size: 22.5,
      front_text_left_blank: ['NAME!', 'text 2'], front_text_note: expect.stringContaining('print empty'),
    });
    expect(shown(r)).toEqual(['https://preview.test/Premium Back']);
    expect(sent('/design.uucd_preview')[0]!.body).toMatchObject({ design_id: '709410', side: 'Premium Back' });
    expect(calls.some((c) => c.path.includes('cart') || c.path.startsWith('upload'))).toBe(false);
    await h.close();
  });

  it('says when a folded card takes an inside photo', async () => {
    const { h } = await open({ bare: true });
    const r = parseToolResult((await h.callTool('ink_preview_message', { ...CARD, format: 'folded' })) as never);
    expect(r).toEqual({ card: 'Breakdance Gpa', format: 'folded', photo_slots: [], inside_photo: 'optional', fits: true, font_size: 22.5 });
    await h.close();
  });

  it('says when the message would be cut off, instead of drawing it cut', async () => {
    const { h, sent } = await open({ tooLong: true });
    const r = await h.callTool('ink_preview_message', CARD);
    expect(parseToolResult(r as never)).toMatchObject({ fits: false, note: expect.stringMatching(/cut off/) });
    expect(images(r)).toEqual([]);
    expect(sent('/design.uucd_preview')).toEqual([]);
    await h.close();
  });

  it('refuses a card that is not in that category', async () => {
    const { h } = await open();
    const r = await h.callTool('ink_preview_message', { ...CARD, product_id: 99 });
    expect(textOf(r as never)).toMatch(/no card 99 in category 3/);
    await h.close();
  });
});

describe('ink_prepare_card', () => {
  const photos = [{ path: 'a.jpg' }, { path: 'b.jpg' }];

  it('previews first: names the card, the photos and what it replaces, and sends nothing', async () => {
    const { h, calls } = await open({ cart: [{ item_id: 'old', title: 'Old card' }] });
    const preview = JSON.stringify(await confirmPreview(h, 'ink_prepare_card', { ...CARD, photos }));
    expect(preview).toContain('REPLACES what is in the cart: Old card');
    expect(preview).toContain('uploading 2 photos to Ink');
    expect(preview).toContain('a.jpg');
    expect(preview).toContain('Love, Ada');
    expect(calls.some((c) => c.path === '/cart' || c.path.startsWith('upload'))).toBe(false);
    await h.close();
  });

  it('uploads, has Ink draw every side, and only then fills the cart', async () => {
    const { h, calls, sent } = await open();
    const r = await callConfirmed(h, 'ink_prepare_card', { ...CARD, format: 'folded', photos, inside_photo: { path: 'a.jpg' } });
    expect(parseToolResult(r as never)).toMatchObject({ in_cart: true, item_id: 'i1', format: 'folded', price_usd: 4.5, next: expect.stringMatching(/Not ordered/) });
    expect(shown(r)).toEqual(['Front', 'Inside Left', 'Inside Right'].map((s) => `https://preview.test/${s}`));

    const order = calls.map((c) => c.path).filter((p) => p === '/cart' || p.startsWith('upload') || p.includes('uucd_preview'));
    expect(order).toEqual([
      'upload a.jpg', 'upload b.jpg', 'upload a.jpg',
      '/design.uucd_preview', '/design.uucd_preview', '/design.uucd_preview', '/cart',
    ]);
    const body = sent('/cart')[0]!.body!;
    expect(body).toMatchObject({
      template: 'ink_folded_portrait', subproduct_id: '12857', category_id: '3', clear_cart: true, message: CARD.message,
      message_font_name: 'MuseoSlab-300', message_font_size: '22.500000', message_font_color: '#000000',
      front_images_photo_ids: ['id-a.jpg', 'id-b.jpg'], inner_images_photo_ids: ['id-a.jpg'],
    });
    // The cart gets exactly what Ink was able to draw.
    expect(body.file_data).toBe(sent('/design.uucd_preview')[0]!.body!.file_data);
    const slots = JSON.parse(body.file_data).ucd_data.workspace_set.workspace.template[0].photo_objects.photo_object;
    expect(slots.map((s: any) => [s.orig_w, s.orig_h])).toEqual([[1200, 675], [675, 1200]]); // b.jpg is stored sideways
    await h.close();
  });

  it('counts one photo as one photo', async () => {
    const { h } = await open({ bare: true });
    const args = { ...CARD, format: 'folded', inside_photo: { path: 'a.jpg' } };
    expect(JSON.stringify(await confirmPreview(h, 'ink_prepare_card', args))).toContain('uploading 1 photo to Ink');
    await h.close();
  });

  it('makes a card with no photos', async () => {
    const { h, sent } = await open({ bare: true, cart: null });
    const r = await callConfirmed(h, 'ink_prepare_card', { ...CARD, format: 'classic' });
    expect(parseToolResult(r as never)).toMatchObject({ in_cart: true, format: 'classic' });
    expect(sent('/cart')[0]!.body).toMatchObject({ template: 'ink_classic', front_images_photo_ids: [], inner_images_photo_ids: [null] });
    await h.close();
  });

  it.each([
    [{ brokenPreview: true }, /generatePreviewExternal/],
    [{ emptyPreview: true }, /could not draw the "Front" side/],
  ])('leaves the cart alone when Ink cannot draw the card: %j', async (fake, re) => {
    const { h, sent } = await open({ bare: true, ...fake });
    const r = await callConfirmed(h, 'ink_prepare_card', CARD);
    expect(textOf(r as never)).toMatch(re);
    expect(sent('/cart')).toEqual([]);
    await h.close();
  });

  it('does not claim success when the card is missing from the cart afterwards', async () => {
    const { h } = await open({ bare: true, lost: true });
    expect(textOf((await callConfirmed(h, 'ink_prepare_card', CARD)) as never)).toMatch(/not in the cart/);
    await h.close();
  });

  it.each([
    ['too few photos', {}, { photos: [{ path: 'a.jpg' }] }, /needs 2 photos on the front, and got 1/],
    ['an inside photo on a flat card', {}, { photos, inside_photo: { path: 'a.jpg' } }, /no inside photo/],
    ['a message that will not fit', { tooLong: true }, { photos }, /too long/],
    ['a file that is not a photo', {}, { photos: [{ path: 'notes.txt' }, { path: 'a.jpg' }] }, /txt/],
    ['a file outside the upload folder', {}, { photos: [{ path: '/etc/hosts' }, { path: 'a.jpg' }] }, /outside|not inside/i],
  ])('refuses %s before asking for confirmation', async (_n, fake, args, re) => {
    const { h, calls } = await open(fake);
    const r = (await h.callTool('ink_prepare_card', { ...CARD, ...args })) as { isError?: boolean };
    expect(r.isError).toBe(true);
    expect(textOf(r as never)).toMatch(re);
    expect(calls.some((c) => c.path === '/cart' || c.path.startsWith('upload'))).toBe(false);
    await h.close();
  });
});

it('reads photos from ~/Downloads/ink-mcp unless told otherwise', async () => {
  delete process.env.INK_UPLOAD_DIR;
  const { getUploadDir } = await import('../src/config.js');
  expect(getUploadDir()).toBe(join(process.env.HOME!, 'Downloads', 'ink-mcp'));
  mkdirSync(getUploadDir(), { recursive: true });
});
