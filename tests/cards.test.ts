import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callConfirmed, confirmPreview, createTestHarness, parseToolResult, textOf } from '@chrischall/mcp-utils/test';
import { DESIGN_LIFETIME_MS } from '../src/card-cache.js';
import type { InkClient } from '../src/client.js';
import { registerCardTools } from '../src/tools/cards.js';
import { registerCartTools } from '../src/tools/cart.js';
import { jpeg, png, templatesReply } from './_cards.js';

const FIELDS = ['"NAME!", top center, 6% down', '"text", middle center, 48% down', '"printed", bottom center, 90% down'];
const CARD = { category_id: 3, product_id: '12857', message: 'Happy birthday!\nLove, Ada' };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ink-photos-'));
  process.env.INK_UPLOAD_DIR = dir;
  writeFileSync(join(dir, 'a.jpg'), jpeg(1600, 900));
  writeFileSync(join(dir, 'b.jpg'), jpeg(1600, 900, 6));
  writeFileSync(join(dir, 'sign.png'), Buffer.from(png(1000, 100).split(',')[1]!, 'base64'));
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
  sticky?: boolean;
  unsignable?: boolean;
}

/** Throws on any change: a design is used again, so nothing may write to it. */
function frozen<T>(value: T): T {
  if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(frozen);
  return value;
}

/** What `GET /cart` says about a card sent to `POST /cart`: everything but the design itself. */
function cartItem(body: Record<string, any>): Record<string, unknown> {
  const picture = (placement: string, id: unknown) =>
    id ? [{ placement, photo_id: id, photo_url: `https://photos.test/${String(id).replace(/\.\w+$/, '')}.1680.0.0.${/png$/.test(String(id)) ? 'png' : 'jpg'}` }] : [];
  return {
    item_id: 'i1', title: 'Breakdance Gpa', price: 450, quantity: 1, template_name: body.template,
    subproduct_id: body.subproduct_id, subproduct_category_id: body.category_id, subproduct_option_id: body.style_id,
    media_areas: [
      { placement: 'message', message: body.message },
      ...body.front_messages.flatMap((message: string, i: number) => (message ? [{ placement: `frontmessage_${i}`, message }] : [])),
      ...body.front_images_photo_ids.flatMap((id: string, i: number) => picture(`front_${i}`, id)),
      ...picture('i_i_0', body.inner_images_photo_ids[0]),
      ...picture('sign', body.signature_photo_id),
    ],
  };
}

/** A stand-in for Ink that records every call in order. */
function fakeInk(o: Fake = {}) {
  const calls: Array<{ path: string; body?: Record<string, any> }> = [];
  const downloads: string[] = [];
  let cart = o.cart === undefined ? [] : o.cart;
  const client = {
    async get(path: string) {
      calls.push({ path: `GET ${path}` });
      return cart === null ? {} : { items: cart };
    },
    async post(path: string, body: Record<string, any>) {
      calls.push({ path, body });
      if (path === '/api/v1/signature/list') return { signatures: [{ signature_id: 5, photo_id: 50, photo_url: 'https://photos.test/s.0.0.0.png' }] };
      if (path === '/product/list') return { products: [{ id: 12857, name: 'Breakdance Gpa' }] };
      if (path === '/design.uucd_templates') return frozen(templatesReply({ bareFront: o.bare, unsignable: o.unsignable }));
      if (path === '/design.ink_make_text2') {
        const unlimited = JSON.parse(body.makeTextV2)[7].max_height === 9000;
        return { image: png(800, unlimited ? 900 : 300), size: o.tooLong ? 7.842 : 22.5, leading: 5.22, request_id: 'r' };
      }
      if (path === '/design.uucd_preview') {
        if (o.brokenPreview) throw new Error('PA generatePreviewExternal failed');
        if (o.emptyPreview) return null;
        // As Ink does: one line per front field, dropping what is past max_w. Ten units a letter here.
        const front = JSON.parse(body.file_data).ucd_data.workspace_set.workspace.template[0];
        const cut = (front.text_objects?.text_object ?? []).some((t: any) => t.txt.length * 10 > Number(t.max_w));
        return { preview_url: `https://preview.test/${body.side}${cut ? '?cut' : ''}` };
      }
      if (path === '/cart') {
        cart = o.lost ? [] : [cartItem(body)];
        return { item_id: 'i1' };
      }
      throw new Error(`unexpected ${path}`);
    },
    uploadPhoto: vi.fn(async (p: { fileName: string }) => {
      calls.push({ path: `upload ${p.fileName}` });
      return `id-${p.fileName}`;
    }),
    async delete(path: string, params: Record<string, string>) {
      calls.push({ path: `DELETE ${path}`, body: params });
      if (!o.sticky) cart = [];
      return {};
    },
    async downloadImage(url: string) {
      downloads.push(url);
      // As Ink does: only the original keeps the EXIF orientation.
      if (url.endsWith('.0.0.0.jpg')) return jpeg(1600, 900, 6);
      if (url.endsWith('.0.0.0.png')) return Buffer.from(png(900, 1600).split(',')[1]!, 'base64');
      if (url.endsWith('.jpg')) return jpeg(1680, 945);
      return Buffer.from(url);
    },
  };
  return { client, calls, downloads, sent: (path: string) => calls.filter((c) => c.path === path) };
}

async function open(o?: Fake) {
  const ink = fakeInk(o);
  const h = await createTestHarness((s) => {
    registerCardTools(s, ink.client as unknown as InkClient);
    registerCartTools(s, ink.client as unknown as InkClient);
  });
  return { ...ink, h };
}

const images = (r: unknown) => (r as { content: Array<{ type: string; data?: string }> }).content.filter((c) => c.type === 'image');
const shown = (r: unknown) => images(r).map((i) => Buffer.from(i.data!, 'base64').toString());

describe('ink_preview_message', () => {
  it("returns the message side as a picture, and what the card needs", async () => {
    const { h, sent, calls } = await open();
    const r = await h.callTool('ink_preview_message', CARD);
    expect(parseToolResult(r as never)).toEqual({
      card: 'Breakdance Gpa', format: 'flat', color: 'Gray', colors: ['Gray', 'Gold'], photo_slots: ['square, top left', 'tall, bottom right'], fits: true, font_size: 22.5,
      front_text_fields: FIELDS, front_text: ['', '', 'printed'], front_text_note: expect.stringContaining('print blank'),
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

describe('front text', () => {
  const front_text = ['Ada', '', 'Est. 2026'];
  const frontOf = (body: any) => JSON.parse(body.file_data).ucd_data.workspace_set.workspace.template[0];
  const printed = (body: any) => frontOf(body).text_objects.text_object.map((t: any) => t.txt);

  it('is shown on a picture of the front', async () => {
    const { h, sent } = await open();
    const r = await h.callTool('ink_preview_message', { ...CARD, front_text });
    expect(parseToolResult(r as never)).toMatchObject({
      front_text, front_text_note: expect.stringContaining('print blank'), front_picture: expect.stringContaining('without the photos'),
    });
    expect(shown(r)).toEqual(['https://preview.test/Front', 'https://preview.test/Premium Back']);
    expect(printed(sent('/design.uucd_preview').at(-1)!.body)).toEqual(front_text);
    await h.close();
  });

  it('is checked in black, with no pictures behind it, and only where there is text', async () => {
    const { h, sent } = await open();
    await h.callTool('ink_preview_message', { ...CARD, front_text });
    const [shownAs, whole] = sent('/design.uucd_preview').map((c) => frontOf(c.body));
    expect(shownAs).not.toHaveProperty('photo_objects');
    expect(shownAs).not.toHaveProperty('raster_objects');
    expect(shownAs.text_objects.text_object).toMatchObject([{ txt: 'Ada', color: '000000', max_w: '200' }, { txt: 'Est. 2026' }]);
    expect(whole.text_objects.text_object[0].max_w).toBe(1200);
    await h.close();
  });

  it('can be emptied without asking Ink to check anything', async () => {
    const { h, sent } = await open();
    await h.callTool('ink_preview_message', { ...CARD, front_text: ['', '', ''] });
    expect(sent('/design.uucd_preview')).toHaveLength(2);
    await h.close();
  });

  it('goes to the cart, in the design and as a list', async () => {
    const { h, sent } = await open();
    const args = { ...CARD, front_text, photos: [{ path: 'a.jpg' }, { path: 'b.jpg' }] };
    expect(JSON.stringify(await confirmPreview(h, 'ink_prepare_card', args))).toContain('Est. 2026');
    const r = await callConfirmed(h, 'ink_prepare_card', args);
    expect(parseToolResult(r as never)).toMatchObject({ in_cart: true, front_text });
    const body = sent('/cart')[0]!.body!;
    expect(body.front_messages).toEqual(front_text);
    expect(printed(body)).toEqual(front_text);
    expect(frontOf(body).text_objects.text_object[0].color).toBe('ffffff');
    await h.close();
  });

  it.each([
    ['the text Ink would cut off', {}, ['Ada', '', 'A line that is far too long'], /too long.*"A line that is far too long" \("printed", bottom/],
    ['the wrong number of texts', {}, ['Ada'], /has 3 front text fields, and got 1[^]*NAME!/],
    ['text for a card with no fields', { bare: true }, ['Ada'], /has 0 front text fields[^]*Leave front_text out/],
    ['a line break', {}, ['Ada\nBo', '', ''], /line break/],
    ['a written-out line break', {}, ['Ada\\nBo', '', ''], /line break/],
  ])('refuses %s', async (_n, fake, texts, re) => {
    const { h } = await open(fake);
    const r = (await h.callTool('ink_preview_message', { ...CARD, front_text: texts })) as { isError?: boolean };
    expect(r.isError).toBe(true);
    expect(textOf(r as never)).toMatch(re);
    expect(textOf(r as never)).not.toMatch(/"Ada" \(/);
    await h.close();
  });

  it('is put back in its own fields when the cart is drawn', async () => {
    const area = (n: number, message: string) => ({ placement: `frontmessage_${n}`, type: 'text', message });
    const { h, sent } = await open({ cart: [{ ...IN_CART, media_areas: [...IN_CART.media_areas, area(2, 'Est. 2026'), area(0, 'Ada')] }] });
    const r = await h.callTool('ink_get_cart', {});
    expect((parseToolResult(r as never) as any).cards[0].front_text).toEqual(['Ada', 'Est. 2026']);
    expect(printed(sent('/design.uucd_preview')[0]!.body)).toEqual(['Ada', '', 'Est. 2026']);
    await h.close();
  });
});

describe('color and signature', () => {
  const side = (body: any, i: number) => JSON.parse(body.file_data).ucd_data.workspace_set.workspace.template[i];
  const photos = [{ path: 'a.jpg' }, { path: 'b.jpg' }];

  it('shows the front in the chosen color', async () => {
    const { h, sent } = await open();
    const r = await h.callTool('ink_preview_message', { ...CARD, color: 'Gold' });
    expect(parseToolResult(r as never)).toMatchObject({ color: 'Gold', colors: ['Gray', 'Gold'] });
    expect(shown(r)).toEqual(['https://preview.test/Front', 'https://preview.test/Premium Back']);
    expect(side(sent('/design.uucd_preview')[0]!.body, 0).raster_objects.raster_object[0].name).toBe('Gold');
    await h.close();
  });

  it('uploads the signature and puts both in the cart', async () => {
    const { h, sent, calls } = await open();
    const args = { ...CARD, color: 'Gold', photos, signature: { path: 'sign.png' } };
    const preview = JSON.stringify(await confirmPreview(h, 'ink_prepare_card', args));
    expect(preview).toContain('uploading 2 photos and a signature to Ink');
    expect(preview).toContain('sign.png');
    expect(preview).toContain('Gold');
    const r = await callConfirmed(h, 'ink_prepare_card', args);
    expect(parseToolResult(r as never)).toMatchObject({ in_cart: true, color: 'Gold' });
    expect(calls.filter((c) => c.path.startsWith('upload')).map((c) => c.path)).toEqual(['upload a.jpg', 'upload b.jpg', 'upload sign.png']);
    const body = sent('/cart')[0]!.body!;
    expect(body).toMatchObject({ style_id: '3868', signature_photo_id: 'id-sign.png', inner_images_photo_ids: [null] });
    expect(side(body, 1).asset_objects.asset_object[1]).toMatchObject({ file: 'id-sign.png', w: 235, h: 23.5 });
    await h.close();
  });

  it('signs with a saved signature, without uploading it', async () => {
    const { h, sent, calls } = await open({ bare: true });
    const args = { ...CARD, signature: { signature_id: 5 } };
    expect(JSON.stringify(await confirmPreview(h, 'ink_prepare_card', args))).toContain('in the Ink cart, signed with the saved signature');
    await callConfirmed(h, 'ink_prepare_card', args);
    const body = sent('/cart')[0]!.body!;
    expect(body.signature_photo_id).toBe('50');
    expect(side(body, 1).asset_objects.asset_object[1]).toMatchObject({ file: '50' });
    expect(calls.some((c) => c.path.startsWith('upload'))).toBe(false);
    await h.close();
  });

  it('takes one confirmation for a signature id given as a number, then as text', async () => {
    const { h, sent } = await open({ bare: true });
    const { confirmToken } = await confirmPreview(h, 'ink_prepare_card', { ...CARD, signature: { signature_id: 5 } });
    await h.callTool('ink_prepare_card', { ...CARD, category_id: '3', signature: { signature_id: '5' }, confirmToken });
    expect(sent('/cart')).toHaveLength(1);
    await h.close();
  });

  it.each([
    ['an unknown saved signature', { signature_id: 6 }, /no saved signature with id 6/],
    ['a saved signature and a picture together', { signature_id: 5, path: 'sign.png' }, /both a saved signature/],
    ['a saved signature and an upload together', { signature_id: 5, blobKey: 'k' }, /both a saved signature/],
  ])('refuses %s', async (_n, signature, re) => {
    const { h } = await open({ bare: true });
    expect(textOf((await h.callTool('ink_prepare_card', { ...CARD, signature })) as never)).toMatch(re);
    await h.close();
  });

  it('can upload a signature alone', async () => {
    const { h } = await open({ bare: true });
    const preview = await confirmPreview(h, 'ink_prepare_card', { ...CARD, signature: { path: 'sign.png' } });
    expect(JSON.stringify(preview)).toContain('uploading a signature to Ink');
    await h.close();
  });

  it.each([
    ['a signature that is not a PNG', {}, /png/i],
    ['a signature on a card with no place for one', { unsignable: true }, /no place for a signature/],
  ])('refuses %s', async (_n, fake, re) => {
    const { h, calls } = await open(fake);
    const r = await h.callTool('ink_prepare_card', { ...CARD, photos, signature: { path: 'a.jpg' } });
    expect(textOf(r as never)).toMatch(re);
    expect(calls.some((c) => c.path.startsWith('upload'))).toBe(false);
    await h.close();
  });

  it('are both drawn again from the cart', async () => {
    const sign = { placement: 'sign', type: 'image', photo_id: 40, photo_url: 'https://photos.test/s.1680.0.0.png' };
    const card = { ...IN_CART, template_name: 'ink_premium_portrait', subproduct_option_id: 3868, media_areas: [IN_CART.media_areas[0], sign] };
    const { h, sent } = await open({ cart: [card] });
    const r = await h.callTool('ink_get_cart', {});
    expect((parseToolResult(r as never) as any).cards[0]).toMatchObject({ signed: true, photos: 0 });
    const body = sent('/design.uucd_preview')[0]!.body;
    expect(side(body, 0).raster_objects.raster_object[0].name).toBe('Gold');
    expect(side(body, 1).asset_objects.asset_object[1].file).toBe('40');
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

const IN_CART = {
  item_id: 'i1', item_type: 'cards', title: 'Breakdance Gpa', template_name: 'ink_folded_portrait', price: 450, quantity: 1,
  subproduct_id: 12857, subproduct_category_id: 3,
  media_areas: [
    { placement: 'message', type: 'text', message: 'Hi\nAda' },
    { placement: 'i_i_0', type: 'image', photo_id: 30, photo_url: 'https://photos.test/c.1680.0.0.jpg' },
    { placement: 'front_1', type: 'image', photo_id: 20, photo_url: 'https://photos.test/b.1680.0.0.png' },
    { placement: 'front_0', type: 'image', photo_id: 10, photo_url: 'https://photos.test/a.1680.0.0.jpg' },
  ],
};

describe('ink_get_cart', () => {
  const details = { item_id: 'i1', card: 'Breakdance Gpa', format: 'folded', message: 'Hi\nAda', photos: 3, signed: false, quantity: 1, price_usd: 4.5 };

  it('redraws the card from what is in the cart, each photo in its own slot', async () => {
    const { h, sent, calls } = await open({ cart: [IN_CART] });
    const r = await h.callTool('ink_get_cart', {});
    expect(parseToolResult(r as never)).toEqual({ cards: [details], pictures: expect.any(String), note: expect.stringMatching(/Not ordered/) });
    expect(shown(r)).toEqual(['Front', 'Inside Left', 'Inside Right'].map((s) => `https://preview.test/${s}`));
    const sides = JSON.parse(sent('/design.uucd_preview')[0]!.body!.file_data).ucd_data.workspace_set.workspace.template;
    const files = sides.map((s: any) => s.photo_objects?.photo_object.map((p: any) => [p.file, p.orig_w]));
    expect(files).toEqual([[['10', 675], ['20', 675]], [['30', 675]], undefined]);
    expect(calls.some((c) => c.path === '/cart' || c.path.startsWith('DELETE'))).toBe(false);
    await h.close();
  });

  it('leaves the pictures out when asked', async () => {
    const { h, calls } = await open({ cart: [IN_CART] });
    const r = await h.callTool('ink_get_cart', { pictures: false });
    expect(parseToolResult(r as never)).toEqual({ cards: [details], note: expect.any(String) });
    expect(calls.map((c) => c.path)).toEqual(['GET /cart']);
    await h.close();
  });

  it('says when the cart is empty', async () => {
    const { h } = await open();
    expect(parseToolResult((await h.callTool('ink_get_cart', {})) as never)).toEqual({ cards: [], note: 'The cart is empty.' });
    await h.close();
  });

  it.each([
    ['Ink cannot draw it', { emptyPreview: true }, {}, /could not draw/],
    ['it is a format this server does not know', {}, { template_name: 'ink_pack' }, /cannot draw/],
    ['a photo address has a new shape', {}, { media_areas: [{ placement: 'front_0', photo_id: 10, photo_url: 'https://photos.test/a.jpg' }] }, /could not read a photo/],
    ['it is not a card', {}, { template_name: undefined, media_areas: undefined }, /cannot draw/],
  ])('still lists an item when %s', async (_n, fake, change, why) => {
    const { h } = await open({ cart: [{ ...IN_CART, ...change }], ...fake });
    const r = await h.callTool('ink_get_cart', {});
    expect((parseToolResult(r as never) as any).cards[0]).toMatchObject({ item_id: 'i1', no_picture: expect.stringMatching(why) });
    expect(images(r)).toEqual([]);
    await h.close();
  });
});

it('draws a cart card whose photo slots are empty', async () => {
  const { h, sent } = await open({ cart: [{ ...IN_CART, media_areas: [IN_CART.media_areas[0]] }] });
  const r = await h.callTool('ink_get_cart', {});
  expect((parseToolResult(r as never) as any).cards[0]).toMatchObject({ photos: 0 });
  expect(images(r)).toHaveLength(3);
  expect(sent('/design.uucd_preview')).toHaveLength(3);
  await h.close();
});

describe('ink_remove_from_cart', () => {
  it('names the card first, then removes it and checks', async () => {
    const { h, calls } = await open({ cart: [IN_CART] });
    expect(JSON.stringify(await confirmPreview(h, 'ink_remove_from_cart', { item_id: 'i1' }))).toContain('Remove \\"Breakdance Gpa\\" from the Ink cart');
    expect(calls.some((c) => c.path.startsWith('DELETE'))).toBe(false);
    const r = await callConfirmed(h, 'ink_remove_from_cart', { item_id: 'i1' });
    expect(parseToolResult(r as never)).toEqual({ removed: true, item_id: 'i1', card: 'Breakdance Gpa', left_in_cart: 0 });
    expect(calls.find((c) => c.path === 'DELETE /cart')!.body).toEqual({ item_id: 'i1' });
    await h.close();
  });

  it('refuses an item that is not there, and does not claim a removal that did not happen', async () => {
    const { h } = await open({ cart: [IN_CART], sticky: true });
    expect(textOf((await h.callTool('ink_remove_from_cart', { item_id: 'nope' })) as never)).toMatch(/no item nope in the cart/);
    expect(textOf((await callConfirmed(h, 'ink_remove_from_cart', { item_id: 'i1' })) as never)).toMatch(/still in the cart/);
    await h.close();
  });
});

it('reads photos from ~/Downloads/ink-mcp unless told otherwise', async () => {
  delete process.env.INK_UPLOAD_DIR;
  const { getUploadDir } = await import('../src/config.js');
  expect(getUploadDir()).toBe(join(process.env.HOME!, 'Downloads', 'ink-mcp'));
  mkdirSync(getUploadDir(), { recursive: true });
});

describe('requests', () => {
  // Every request to Ink, pictures included: what a user waits for.
  const photos = [{ path: 'a.jpg' }, { path: 'b.jpg' }];
  const front_text = ['Ada', '', 'Est. 2026'];
  const counter = (ink: { calls: unknown[]; downloads: unknown[] }) => {
    let before = 0;
    return () => {
      const total = ink.calls.length + ink.downloads.length;
      const made = total - before;
      before = total;
      return made;
    };
  };

  /** Agree the wording, confirm the card, then look at the cart twice. */
  async function flow(args: Record<string, unknown>) {
    const ink = await open();
    const made = counter(ink);
    const counts: Record<string, number> = {};
    const { photos: _photos, ...wording } = args;
    await ink.h.callTool('ink_preview_message', wording);
    counts.preview = made();
    const { confirmToken } = await confirmPreview(ink.h, 'ink_prepare_card', args);
    counts.ask = made();
    const asked = ink.calls.length;
    expect(parseToolResult((await ink.h.callTool('ink_prepare_card', { ...args, confirmToken })) as never)).toMatchObject({ in_cart: true });
    counts.confirmed = made();
    const confirmed = ink.calls.slice(asked).map((c) => c.path);
    const drawnFor = async () => {
      const from = ink.calls.length;
      expect(images(await ink.h.callTool('ink_get_cart', {}))).toHaveLength(2);
      return ink.calls.slice(from).flatMap((c) => (c.path === '/design.uucd_preview' ? [c.body!.file_data] : []));
    };
    const redrawn = await drawnFor();
    counts.cart = made();
    await drawnFor();
    counts.cartAgain = made();
    await ink.h.close();
    return { counts, confirmed, redrawn, fileData: ink.sent('/cart')[0]!.body!.file_data as string };
  }

  it('a typical card takes 20, from the wording to the cart', async () => {
    const { counts } = await flow({ ...CARD, photos });
    expect(counts).toEqual({ preview: 5, ask: 1, confirmed: 9, cart: 5, cartAgain: 5 }); // was 5, 4, 12, 9, 9
  });

  it('a card with front text takes 26', async () => {
    const { counts } = await flow({ ...CARD, photos, front_text });
    expect(counts).toEqual({ preview: 11, ask: 1, confirmed: 9, cart: 5, cartAgain: 5 }); // was 11, 8, 16, 9, 9
  });

  it('still draws every side and reads the cart on both sides of filling it, after confirmation', async () => {
    const { confirmed, redrawn, fileData } = await flow({ ...CARD, photos, front_text, color: 'Gold' });
    expect(confirmed).toEqual([
      'GET /cart', 'upload a.jpg', 'upload b.jpg', '/design.uucd_preview', '/design.uucd_preview', '/cart', 'GET /cart',
    ]);
    expect(redrawn).toEqual([fileData, fileData]);
  });

  it('shows a cart from an earlier run without the cut-off check, and downloads each photo once', async () => {
    const ink = await open({ cart: [IN_CART], tooLong: true });
    const made = counter(ink);
    await ink.h.callTool('ink_get_cart', {});
    expect(made()).toBe(12); // was 13: cart, design, message, 3 photos, 3 sides drawn and downloaded
    expect(ink.sent('/design.ink_make_text2')).toHaveLength(1);
    const first = ink.sent('/design.uucd_preview')[0]!.body!.file_data;
    await ink.h.callTool('ink_get_cart', {});
    expect(made()).toBe(7); // was 13
    expect(ink.sent('/design.uucd_preview').at(-1)!.body!.file_data).toBe(first);
    expect(ink.downloads.filter((u) => u.startsWith('https://photos.test/'))).toHaveLength(3);
    await ink.h.close();
  });

  it('checks a message again only when something about it changed', async () => {
    const { h, sent } = await open({ tooLong: true });
    const texts = () => sent('/design.ink_make_text2').length;
    expect(parseToolResult((await h.callTool('ink_preview_message', CARD)) as never)).toMatchObject({ fits: false });
    expect(texts()).toBe(2);
    expect(parseToolResult((await h.callTool('ink_preview_message', CARD)) as never)).toMatchObject({ fits: false });
    expect(texts()).toBe(2);
    await h.callTool('ink_preview_message', { ...CARD, message: 'Shorter' });
    await h.callTool('ink_preview_message', { ...CARD, format: 'folded' });
    expect(texts()).toBe(6);
    await h.close();
  });

  it('refuses front text that is too long every time, and checks new text', async () => {
    const { h, sent } = await open();
    const long = { ...CARD, front_text: ['Ada', '', 'A line that is far too long'] };
    for (let i = 0; i < 2; i++) expect(textOf((await h.callTool('ink_preview_message', long)) as never)).toMatch(/too long for one line/);
    expect(sent('/design.uucd_preview')).toHaveLength(6); // all the text, then each field alone; was 12
    await h.callTool('ink_preview_message', { ...CARD, front_text });
    expect(sent('/design.uucd_preview')).toHaveLength(10); // two for the check, two to show
    await h.close();
  });

  it('downloads a saved signature once, but reads the saved list every time', async () => {
    const { h, sent, downloads } = await open({ bare: true });
    await callConfirmed(h, 'ink_prepare_card', { ...CARD, signature: { signature_id: 5 } });
    expect(downloads.filter((u) => u.startsWith('https://photos.test/'))).toHaveLength(1);
    expect(sent('/api/v1/signature/list')).toHaveLength(2);
    await h.close();
  });

  it('reads the design again after five minutes', async () => {
    const start = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(start); // before open(): the cache takes its clock then
    const { h, sent } = await open();
    const reads = async (at: number) => {
      now.mockReturnValue(start + at);
      await h.callTool('ink_preview_message', CARD);
      return ['/product/list', '/design.uucd_templates', '/design.ink_make_text2'].map((p) => sent(p).length);
    };
    expect(await reads(0)).toEqual([1, 1, 1]);
    expect(await reads(DESIGN_LIFETIME_MS - 1)).toEqual([1, 1, 1]);
    expect(await reads(DESIGN_LIFETIME_MS)).toEqual([2, 2, 2]);
    now.mockRestore();
    await h.close();
  });

  it('reads the design again once Ink could not draw with it', async () => {
    const fake: Fake = { brokenPreview: true };
    const { h, sent } = await open(fake);
    expect(textOf((await h.callTool('ink_preview_message', CARD)) as never)).toMatch(/generatePreviewExternal/);
    fake.brokenPreview = false;
    expect(images(await h.callTool('ink_preview_message', CARD))).toHaveLength(1);
    expect(sent('/design.uucd_templates')).toHaveLength(2);
    expect(sent('/design.ink_make_text2')).toHaveLength(2);
    await h.close();
  });

  it.each([
    ['/product/list', null, /no card 12857 in category 3/],
    ['/design.uucd_templates', null, /no design/],
    ['/design.ink_make_text2', { size: 22.5 }, /did not render/],
  ])('does not keep a useless reply from %s', async (path, bad, re) => {
    const { h, client } = await open();
    const post = client.post;
    client.post = async (p, body) => (p === path ? (bad as never) : post(p, body));
    expect(textOf((await h.callTool('ink_preview_message', CARD)) as never)).toMatch(re);
    client.post = post;
    expect(images(await h.callTool('ink_preview_message', CARD))).toHaveLength(1);
    await h.close();
  });

  it('shares a read in progress, and nothing between two clients', async () => {
    const a = await open();
    await Promise.all([a.h.callTool('ink_preview_message', CARD), a.h.callTool('ink_preview_message', CARD)]);
    expect(a.sent('/design.uucd_templates')).toHaveLength(1);
    const b = await open();
    await b.h.callTool('ink_preview_message', CARD);
    expect(b.sent('/design.uucd_templates')).toHaveLength(1);
    await a.h.close();
    await b.h.close();
  });
});
