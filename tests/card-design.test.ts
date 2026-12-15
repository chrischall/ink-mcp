import { describe, it, expect } from 'vitest';
import {
  buildFileData,
  formatOf,
  isCutOff,
  placeFrontText,
  placeMessage,
  placePhoto,
  readDesign,
  textRenderBody,
  uprightImageSize,
} from '../src/card-design.js';
import { jpeg, png, templatesReply } from './_cards.js';

describe('readDesign', () => {
  it('picks the printed sides, the template name and the message box for each format', () => {
    const flat = readDesign(templatesReply(), 'flat');
    expect(flat).toMatchObject({ template: 'ink_premium_portrait', designId: '709410', photoSlots: ['square, top left', 'tall, bottom right'], hasInsidePhoto: false });
    expect(flat.sides.map((s) => s.caption)).toEqual(['Front', 'Premium Back']);
    expect(flat.messageSide.caption).toBe('Premium Back');

    const folded = readDesign(templatesReply(), 'folded');
    expect(folded).toMatchObject({ template: 'ink_folded_portrait', hasInsidePhoto: true });
    expect(folded.messageSide.caption).toBe('Inside Right');

    // Past orders call the classic format plain `ink_classic`, with no orientation.
    expect(readDesign(templatesReply(), 'classic').template).toBe('ink_classic');
    expect(readDesign(templatesReply({ landscape: true }), 'flat').template).toBe('ink_premium_landscape');
  });

  it('keeps only the default colour, empties the signature, and lists the front text fields', () => {
    const d = readDesign(templatesReply(), 'flat');
    expect(d.sides[0]!.raster_objects!.raster_object).toEqual([{ id: '0', name: 'Gray', is_default: 1 }]);
    expect(d.sides[1]!.asset_objects!.asset_object).toEqual([]);
    expect(d.sides.every((s) => s.auto_align === 0)).toBe(true);
    expect(d.frontText).toEqual(['"NAME!", top center, 6% down', '"text", middle center, 48% down', '"printed", bottom center, 90% down']);
  });

  it('says where each slot is, as slot order does not follow the layout', () => {
    const r = templatesReply();
    const [a, b] = r.ucd_data.workspace_set.workspace.template[0]!.photo_objects!.photo_object;
    Object.assign(a!, { x: '90', y: '250', w: '300', h: '160' });
    Object.assign(b!, { x: '-20', y: '-20', w: '520', h: '703' }); // bleeds off every edge
    expect(readDesign(r, 'flat').photoSlots).toEqual(['wide, middle center', 'tall, middle center']);
  });

  it('copes with a front that has no photos, text or colour layers', () => {
    const d = readDesign(templatesReply({ bareFront: true }), 'flat');
    expect(d).toMatchObject({ photoSlots: [], frontText: [] });
    expect(placeFrontText(d, [])).toBe(d);
  });

  it('takes the first colour when none is marked as the default', () => {
    const r = templatesReply();
    r.ucd_data.workspace_set.workspace.template[0]!.raster_objects!.raster_object.forEach((o) => (o.is_default = '0'));
    expect(readDesign(r, 'flat').sides[0]!.raster_objects!.raster_object[0]!.name).toBe('Gray');
  });

  it('copes with a colour layer that has no colours', () => {
    const r = templatesReply();
    r.ucd_data.workspace_set.workspace.template[0]!.raster_objects!.raster_object = [];
    expect(readDesign(r, 'flat').sides[0]!.raster_objects!.raster_object).toEqual([]);
  });

  it.each([
    ['no template at all', {}],
    ['a format the card is not sold in', { ...templatesReply(), ucd_config: { ...templatesReply().ucd_config, support_template_types: [] } }],
    ['no message box', templatesReply({ noMessageBox: true })],
    ['a missing side', templatesReply({ dropSide: 'Premium Back' })],
  ])('refuses %s', (_name, reply) => {
    expect(() => readDesign(reply as never, 'flat')).toThrow(/cannot build this card/);
  });
});

describe('the message', () => {
  const design = readDesign(templatesReply(), 'flat');

  it('asks Ink to render it the way the app does', () => {
    const body = textRenderBody(design, 'Hi\nthere');
    expect(body.file).toBe('/photos/text/text-2-0.png');
    const [text, font, color, size, align, leading, , opts] = JSON.parse(body.makeTextV2 as string);
    expect([text, font, color, size, align, leading]).toEqual(['Hi\nthere', 'MuseoSlab-300.ttf', '#000000', '23.4', 'LEFT', '5.2']);
    expect(opts).toMatchObject({ w: 280.5, h: 342.6, max_height: 342.6 - 63.409, web_w: 480, web_h: 663 });
    expect(opts.auto_size_setting).toHaveLength(3);
  });

  it('finds the smallest size whatever order Ink lists them in', async () => {
    const reversed = { ...design, textSizes: [...design.textSizes].reverse() };
    const free = async () => ({ image: png(10, 884), size: 7.842 });
    expect(await isCutOff(reversed, 'x', { image: png(10, 816), size: 7.842 }, free)).toBe(true);
  });

  it('spots a message that is cut off only at the smallest size', async () => {
    const free = async () => ({ image: png(10, 884), size: 7.842 });
    expect(await isCutOff(design, 'x', { image: png(10, 816), size: 7.842 }, free)).toBe(true);
    expect(await isCutOff(design, 'x', { image: png(10, 884), size: 7.842 }, free)).toBe(false);
    const never = async () => expect.fail('a larger size always fits');
    expect(await isCutOff(design, 'x', { image: png(10, 884), size: 22.5 }, never)).toBe(false);
  });

  it('measures the cut-off check with no height limit, at the size Ink chose', async () => {
    let sent: Record<string, unknown> = {};
    await isCutOff(design, 'x', { image: png(1, 1), size: 7.842 }, async (b) => {
      sent = b;
      return { image: png(1, 1), size: 7.842 };
    });
    const v = JSON.parse(sent.makeTextV2 as string);
    expect(v[3]).toBe('7.842');
    expect(v[7]).toMatchObject({ h: 9000, max_height: 9000, auto_size_setting: [{ size: 7.842, leading: 0.003 }] });
  });

  it('centers the rendered text in its box (numbers from a captured card)', () => {
    const placed = placeMessage(design, 'Hi\nthere', { image: png(841, 206), size: 22.5, leading: 5.22, request_id: 'r1' });
    const text = placed.messageSide.text_objects!.text_object[0]!;
    expect(text).toMatchObject({ h: 74, y: 315, size: '22.5', leading: '5.22', request_id: 'r1', txt: 'Hi\\nthere' });
    expect(text).not.toHaveProperty('_debug');
    // The original is untouched, so one design can be rendered twice.
    expect(design.messageSide.text_objects!.text_object[0]!.txt).toBe('Default message');
  });

  it('refuses a reply that is not an image', () => {
    expect(() => placeMessage(design, 'x', { image: 'data:,nope', size: 1 })).toThrow(/did not render/);
    expect(() => placeMessage(design, 'x', {})).toThrow(/did not render/);
  });
});

describe('photos', () => {
  const slot = { id: '0', media_area_id: '9', x: '10', y: '20', w: '100', h: '200', rotate: '3', file: '' };

  it('covers the slot and centers the crop', () => {
    const wide = placePhoto(slot, { id: 'p', width: 2400, height: 1200 });
    expect(wide).toMatchObject({ file: 'p', orig_w: 1200, orig_h: 600, zoom: 4, pan_x: -150, pan_y: 0, rotate: 3 });
    expect(wide).not.toHaveProperty('media_area_id');
    const tall = placePhoto(slot, { id: 'p', width: 300, height: 1200 });
    expect(tall).toMatchObject({ zoom: 1, pan_x: 0, pan_y: -100 });
  });

  it('reads the upright size, turning a sideways phone photo', () => {
    expect(uprightImageSize(jpeg(1600, 900))).toEqual({ width: 1600, height: 900 });
    expect(uprightImageSize(jpeg(1600, 900, 6))).toEqual({ width: 900, height: 1600 });
    expect(uprightImageSize(jpeg(1600, 900, 3))).toEqual({ width: 1600, height: 900 });
    expect(uprightImageSize(jpeg(1600, 900, 6, 'II'))).toEqual({ width: 900, height: 1600 });
    expect(uprightImageSize(jpeg(1600, 900, 0))).toEqual({ width: 1600, height: 900 });
    expect(uprightImageSize(Buffer.from(png(30, 40).split(',')[1]!, 'base64'))).toEqual({ width: 30, height: 40 });
  });

  it.each([
    ['a truncated JPEG', Buffer.from([0xff, 0xd8, 0xff])],
    ['a JPEG with no frame', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0]), Buffer.alloc(20)])],
    ['a JPEG that loses its markers', Buffer.concat([Buffer.from([0xff, 0xd8, 0, 0, 0, 0]), Buffer.alloc(20)])],
    ['a segment with an impossible length', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), Buffer.alloc(20)])],
    ['a zero-width image', jpeg(0, 900)],
    ['something else', Buffer.alloc(40)],
    ['a truncated PNG', Buffer.from('89504e470d0a1a0a', 'hex')],
  ])('refuses %s', (_n, bytes) => {
    expect(() => uprightImageSize(bytes)).toThrow(/size/);
  });

  it('ignores EXIF it cannot read rather than guessing', () => {
    const cut = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 8]), Buffer.from('Exif\0\0'), jpeg(50, 60).subarray(2)]);
    expect(uprightImageSize(cut)).toEqual({ width: 50, height: 60 });
    const xmp = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 8]), Buffer.from('http:/'), jpeg(50, 60).subarray(2)]);
    expect(uprightImageSize(xmp)).toEqual({ width: 50, height: 60 });
  });
});

it('buildFileData fills the front and inside slots, and marks empty ones', () => {
  const d = readDesign(templatesReply(), 'folded');
  const photo = (id: string) => ({ id, width: 100, height: 100 });
  const sides = (x: string) => JSON.parse(x).ucd_data.workspace_set.workspace.template;
  const full = sides(buildFileData(d, [photo('a'), photo('b')], photo('c')));
  expect(full.map((s: { caption: string }) => s.caption)).toEqual(['Front', 'Inside Left', 'Inside Right']);
  expect(full[0].photo_objects.photo_object.map((p: { file: string }) => p.file)).toEqual(['a', 'b']);
  expect(full[1].photo_objects.photo_object[0].file).toBe('c');
  const empty = sides(buildFileData(d, [], undefined));
  expect(empty[1].photo_objects.photo_object[0]).toMatchObject({ file: '', brightness: '100', is_transparent: 0 });
});

it.each([
  ['ink_premium_portrait', 'flat'],
  ['ink_folded_landscape', 'folded'],
  ['ink_classic', 'classic'],
  ['ink_pack', undefined],
])('knows the format of %s', (template, format) => {
  expect(formatOf(template)).toBe(format);
});
