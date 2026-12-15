// How a card is described to Ink: the `file_data` sent with `POST /cart`.
//
// It is the design from `/design.uucd_templates`, cut down to the sides being
// printed, with the message and photos filled in the way the app does it (build
// 8214, captured 2026-12-15). Everything here is pure; tools/cards.ts does the
// requests. Ink stores whatever it is sent without checking it, even nonsense,
// so an accepted cart proves nothing: render the card with /design.uucd_preview
// before sending it.
import { McpToolError } from '@chrischall/mcp-utils';

export const FORMATS = ['flat', 'folded', 'classic'] as const;
export type Format = (typeof FORMATS)[number];

/** What Ink calls each format in `support_template_types`. */
const SUPPORT: Record<Format, { type: string; folded: number }> = {
  flat: { type: 'premium', folded: 0 },
  folded: { type: 'premium', folded: 1 },
  classic: { type: 'classic', folded: 0 },
};

// Space under the message that the app keeps for a signature: 53.409 + 10 off
// the tallest text, and 58 when centering it.
const SIGNATURE_SPACE = 63.409;
const SIGNATURE_CENTERING = 58;
const RENDER_SCALE = 3;
// The app describes a photo to the design at this long edge, not its real size.
const PHOTO_LONG_EDGE = 1200;

type Layer = Record<string, unknown>;

export interface Side extends Layer {
  id: string;
  caption: string;
  web_w: string;
  web_h: string;
  raster_objects?: { raster_object: Layer[] };
  text_objects?: { text_object: Layer[] };
  photo_objects?: { photo_object: Layer[] };
  asset_objects?: { asset_object: Layer[] };
}

interface TextSize {
  size: number;
  leading: number;
}

export interface TemplatesReply {
  ucd_config: {
    design_id: string | number;
    auto_size_setting: TextSize[];
    support_template_types: Array<{ template_type: string; folded: number; caption: string[] }>;
  };
  ucd_data: { workspace_set: { workspace: { template: Side[] } } };
}

export interface TextRender {
  image?: unknown;
  size?: unknown;
  leading?: unknown;
  request_id?: unknown;
}

/** A color by its name, or by the id the cart gives back. */
export interface ColorPick {
  color?: string;
  styleId?: string;
}

export interface Design {
  /** The `template` name the cart wants. */
  template: string;
  designId: string;
  sides: Side[];
  messageSide: Side;
  /** The front photo slots in order, each as e.g. "tall, top left". */
  photoSlots: string[];
  hasInsidePhoto: boolean;
  /** The front text fields in order, each as e.g. '"Personalize!", top center, 25% down'. */
  frontText: string[];
  /** The colors to choose from, or none when there is only one. Some cards use this for wording, such as "Merry Christmas". */
  colors: string[];
  /** The one chosen. */
  color: string | undefined;
  /** What the cart calls that color; '0' is Ink's default. */
  styleId: string;
  /** Where a signature goes on the message side. */
  signatureBox: Layer | undefined;
  textSizes: TextSize[];
}

export interface PlacedPhoto {
  id: string;
  width: number;
  height: number;
}

/** The format of a cart item, from its template name; undefined for one this server cannot build. */
export function formatOf(template: unknown): Format | undefined {
  const name = String(template);
  if (name === 'ink_classic') return 'classic';
  if (name.startsWith('ink_premium_')) return 'flat';
  if (name.startsWith('ink_folded_')) return 'folded';
  return undefined;
}

function cannotBuild(why: string): McpToolError {
  return new McpToolError(`ink-mcp: cannot build this card: ${why}.`, {
    hint: 'Try another format or card, or make this one in the Ink app.',
  });
}

const photosOf = (side: Side): Layer[] => side.photo_objects?.photo_object ?? [];
const textsOf = (side: Side): Layer[] => side.text_objects?.text_object ?? [];

/** Returns the reply if it has a design in it, and throws if not. */
export function checkTemplates(reply: TemplatesReply): TemplatesReply {
  if (!reply?.ucd_config || !Array.isArray(reply.ucd_data?.workspace_set?.workspace?.template)) {
    throw cannotBuild('Ink sent no design for it');
  }
  return reply;
}

/** The sides, message box and photo slots of a card in one format. The reply is left as it was: it is used again. */
export function readDesign(reply: TemplatesReply, format: Format, pick: ColorPick = {}): Design {
  const { ucd_config: config, ucd_data } = checkTemplates(reply);
  const all = ucd_data.workspace_set.workspace.template;
  const want = SUPPORT[format];
  const support = config.support_template_types.find(
    (s) => s.template_type === want.type && Number(s.folded) === want.folded,
  );
  if (!support) throw cannotBuild(`it is not sold as a ${format} card`);

  const originals = support.caption.map((caption) => {
    const side = all.find((s) => s.caption === caption);
    if (!side) throw cannotBuild(`its "${caption}" side is missing`);
    return side;
  });
  const rasters = originals[0]!.raster_objects?.raster_object ?? [];
  const names = colorNames(rasters);
  const color = pickColor(rasters, names, pick);
  const sides = originals.map((side) => prepareSide(side, color));
  const front = sides[0]!;
  const inner = sides.slice(1);
  const messageSide = inner.find((s) => textsOf(s).length > 0);
  if (!messageSide) throw cannotBuild('it has no place for a message');

  const signature = originals[sides.indexOf(messageSide)]!.asset_objects?.asset_object.find(isSignature);

  const orientation = Number(front.web_w) > Number(front.web_h) ? 'landscape' : 'portrait';
  return {
    template:
      format === 'classic' ? 'ink_classic' : `ink_${format === 'flat' ? 'premium' : 'folded'}_${orientation}`,
    designId: String(config.design_id),
    sides,
    messageSide,
    photoSlots: photosOf(front).map((slot) => describeSlot(slot, front)),
    hasInsidePhoto: inner.some((s) => photosOf(s).length > 0),
    frontText: textsOf(front).map((field) => describeField(field, front)),
    colors: names.length > 1 ? names : [],
    color: names[color],
    styleId: Number(rasters[color]?.is_default) === 1 ? '0' : String(rasters[color]?.subproduct_option_id ?? '0'),
    signatureBox: signature,
    textSizes: config.auto_size_setting,
  };
}

/** Where a layer is on its side, such as "top left". */
function placeOf(slot: Layer, side: Side): string {
  const [x, y, w, h] = [slot.x, slot.y, slot.w, slot.h].map(Number) as [number, number, number, number];
  const third = (middle: number, size: number) => Math.min(2, Math.max(0, Math.floor((middle / size) * 3)));
  const row = ['top', 'middle', 'bottom'][third(y + h / 2, Number(side.web_h))];
  const column = ['left', 'center', 'right'][third(x + w / 2, Number(side.web_w))];
  return `${row} ${column}`;
}

/** A photo slot's shape and place. Ink's slot order does not follow the layout. */
function describeSlot(slot: Layer, side: Side): string {
  const [w, h] = [Number(slot.w), Number(slot.h)];
  const shape = w > h * 1.1 ? 'wide' : h > w * 1.1 ? 'tall' : 'square';
  return `${shape}, ${placeOf(slot, side)}`;
}

/** A text field's hint and place. Most cards give every field the same hint, so say how far down it is too. */
function describeField(field: Layer, side: Side): string {
  const down = Math.round(((Number(field.y) + Number(field.h) / 2) / Number(side.web_h)) * 100);
  return `"${String(field.txt || field.txt_placeholder || 'text')}", ${placeOf(field, side)}, ${down}% down`;
}

/** A copy of a side as the app sends it: in one color, unsigned. */
function prepareSide(original: Side, color: number): Side {
  const side = structuredClone(original);
  side.auto_align = 0;
  if (side.raster_objects) {
    // One entry per color, in the same order on every side.
    const colors = side.raster_objects.raster_object;
    const chosen = colors[color] ?? colors[0];
    side.raster_objects.raster_object = chosen ? [{ ...chosen, is_default: 1 }] : [];
    // Only the front names a text color: its text fields follow the artwork.
    if (chosen?.text_color && side.text_objects) {
      side.text_objects.text_object = textsOf(side).map((field) => ({ ...field, color: chosen.text_color }));
    }
  }
  if (side.asset_objects) side.asset_objects.asset_object = side.asset_objects.asset_object.filter((a) => !isSignature(a));
  return side;
}

const isSignature = (asset: Layer): boolean => Number(asset.is_signature) === 1;

/** The color names, made unique: a few cards leave one blank or use the same name for all. */
function colorNames(colors: Layer[]): string[] {
  const names = colors.map((c) => String(c.name ?? '').trim());
  return names.map((name, i) => (name && names.indexOf(name) === names.lastIndexOf(name) ? name : `${name || 'color'} ${i + 1}`));
}

/** Which color was asked for: by name from a tool, by style id from the cart, or Ink's default. */
function pickColor(colors: Layer[], names: string[], pick: ColorPick): number {
  const standard = Math.max(0, colors.findIndex((c) => Number(c.is_default) === 1));
  if (pick.color !== undefined) {
    const wanted = pick.color.trim().toLowerCase();
    const found = names.findIndex((n) => n.toLowerCase() === wanted);
    if (found < 0) {
      throw new McpToolError(`ink-mcp: this card has no color "${pick.color}".`, {
        hint: names.length > 1 ? `Pick one of: ${names.join(', ')}.` : 'It comes in one color only, so leave color out.',
      });
    }
    return found;
  }
  const found = colors.findIndex((c) => String(c.subproduct_option_id) === pick.styleId);
  return found < 0 ? standard : found;
}

/** The text layer the message goes in, with its box as numbers. */
function messageBox(design: Design) {
  const text = textsOf(design.messageSide)[0]!;
  return {
    text,
    x: Number(text.origin_x),
    y: Number(text.origin_y),
    w: Number(text.origin_w),
    h: Number(text.origin_h),
  };
}

/** The `/design.ink_make_text2` body. `only` renders at one size with no height limit. */
export function textRenderBody(design: Design, message: string, only?: TextSize): Record<string, unknown> {
  const { text, x, y, w, h: boxHeight } = messageBox(design);
  const side = design.messageSide;
  const h = only ? 9000 : boxHeight;
  const options = {
    addtl_space: 0,
    auto_size_setting: only ? [only] : design.textSizes,
    foilText: false,
    h,
    w,
    initialize: false,
    is_scodix: false,
    isHebrewText: 0,
    isPrint: 1,
    kern_1_special: 0,
    layer_times: 0,
    max_height: only ? h : h - SIGNATURE_SPACE,
    max_height_available: h,
    max_width: w,
    max_width_available: w,
    opacity: '1.00',
    output: true,
    rotate: '0',
    scale: RENDER_SCALE,
    ucd_large_web: 1,
    view_only: 1,
    web_h: Number(side.web_h),
    web_w: Number(side.web_w),
    x,
    y,
  };
  return {
    file: `/photos/text/text-${side.id}-${text.id}.png`,
    is_hand_writing: 0,
    need_auto_size_setting: 1,
    makeTextV2: JSON.stringify([
      message,
      text.font,
      `#${text.color}`,
      String(only?.size ?? text.size),
      text.align,
      String(only?.leading ?? text.leading),
      '0.0',
      options,
    ]),
  };
}

/** How tall Ink drew the text, at three times its size. Throws if it drew nothing. */
export function renderedHeight(render: TextRender): number {
  const bytes = Buffer.from(String(render?.image ?? '').split(',').pop()!, 'base64');
  if (bytes.length < 24 || bytes.toString('latin1', 1, 4) !== 'PNG') {
    throw new McpToolError('ink-mcp: Ink did not render the message.', { hint: 'Try again, or change the message.' });
  }
  return bytes.readUInt32BE(20);
}

/**
 * Whether Ink cut the message off. It shrinks text to fit, but at the smallest
 * size it drops the lines that are left over and says nothing, so compare with
 * the same text rendered without a height limit.
 */
export async function isCutOff(
  design: Design,
  message: string,
  render: TextRender,
  renderText: (body: Record<string, unknown>) => Promise<TextRender>,
): Promise<boolean> {
  const smallest = design.textSizes.reduce((a, b) => (b.size < a.size ? b : a));
  if (Number(render.size) > smallest.size) return false;
  const whole = await renderText(textRenderBody(design, message, smallest));
  return renderedHeight(whole) > renderedHeight(render);
}

/** A copy of the design with the rendered message in place. */
export function placeMessage(design: Design, message: string, render: TextRender): Design {
  const height = renderedHeight(render);
  const { text, x, y, w, h } = messageBox(design);
  const textHeight = Math.round(height / RENDER_SCALE + Number(render.leading));
  const { _debug, max_h, ...kept } = text;
  const placed: Layer = {
    ...kept,
    default_txt: text.txt,
    txt: message.replaceAll('\n', '\\n'), // a literal backslash + n; the cart's own `message` has real ones
    size: String(render.size),
    leading: String(render.leading),
    request_id: render.request_id,
    h: textHeight,
    y: Math.round(y + (h - (textHeight + SIGNATURE_CENTERING)) / 2),
    x,
    w,
    origin_x: x,
    origin_y: y,
    origin_w: w,
    origin_h: h,
    path_w: Number(text.path_w),
    path_h: Number(text.path_h),
    default_max_w: w,
    message_font_sizes: design.textSizes,
    auto_message_font_sizes: design.textSizes,
    realscript_font_sizes: [],
    auto_realscript_font_sizes: [],
    choose_real_script: 0,
    text_draggable: 1,
    text_too_long: 0,
    use_ipsx_render: 0,
    bold: 0,
    italic: 0,
    multiline: 1,
  };
  const messageSide = { ...design.messageSide, text_objects: { text_object: [placed] } };
  return {
    ...design,
    messageSide,
    sides: design.sides.map((s) => (s === design.messageSide ? messageSide : s)),
  };
}

/** A copy of the design signed with a picture, as large as its box allows and level with the message's left edge. */
export function placeSignature(design: Design, picture: PlacedPhoto): Design {
  // Without this link Ink draws `file`; with it, the template's "Tap to sign" prompt.
  const { signed_url, ...box } = design.signatureBox!;
  const [w, h] = [Number(box.w), Number(box.h)];
  const scale = Math.min(w / picture.width, h / picture.height); // Ink itself fills the width and cuts off the rest
  const height = picture.height * scale;
  const signed = { ...box, file: picture.id, w: picture.width * scale, h: height, y: Number(box.y) + (h - height) / 2 };
  const messageSide: Side = {
    ...design.messageSide,
    asset_objects: { asset_object: [...design.messageSide.asset_objects!.asset_object, signed] },
  };
  return { ...design, messageSide, sides: design.sides.map((s) => (s === design.messageSide ? messageSide : s)) };
}

/** What each front text field will print, in order. */
export const frontTexts = (design: Design): string[] => textsOf(design.sides[0]!).map((field) => String(field.txt));

const withFront = (design: Design, front: Side): Design => ({ ...design, sides: [front, ...design.sides.slice(1)] });

/** A copy of the design with one text for each front field; '' leaves that field empty. */
export function placeFrontText(design: Design, texts: string[]): Design {
  const front = design.sides[0]!;
  const text_object = textsOf(front).map((field, i) => ({ ...field, txt: texts[i]! }));
  return text_object.length > 0 ? withFront(design, { ...front, text_objects: { text_object } }) : design;
}

/**
 * Two fronts with only these text fields, in black. Ink prints one line per
 * field and silently drops what does not fit, so the second allows a much
 * longer line: if Ink draws both the same, nothing was dropped.
 */
export function frontTextProbes(design: Design, fields: number[]): [Design, Design] {
  const { raster_objects, photo_objects, ...front } = design.sides[0]!;
  const texts = textsOf(front).filter((_, i) => fields.includes(i)).map((field): Layer => ({ ...field, color: '000000' }));
  const roomy = texts.map((field) => ({ ...field, max_w: Number(field.max_w) + 1000 }));
  return [
    withFront(design, { ...front, text_objects: { text_object: texts } }),
    withFront(design, { ...front, text_objects: { text_object: roomy } }),
  ];
}

/** Fill a slot edge to edge, cropping equally from both sides. */
export function placePhoto(slot: Layer, photo: PlacedPhoto): Layer {
  const { media_area_id, ...kept } = slot;
  const w = Number(slot.w);
  const h = Number(slot.h);
  const scale = PHOTO_LONG_EDGE / Math.max(photo.width, photo.height);
  const aspect = photo.width / photo.height;
  const zoom = Math.max(1, (h * aspect) / w);
  const shownWidth = w * zoom;
  return {
    ...kept,
    file: photo.id,
    x: Number(slot.x),
    y: Number(slot.y),
    w,
    h,
    rotate: Number(slot.rotate),
    orig_w: Math.round(photo.width * scale),
    orig_h: Math.round(photo.height * scale),
    zoom,
    pan_x: (w - shownWidth) / 2,
    pan_y: (h - shownWidth / aspect) / 2,
    brightness: '100',
    contrast: '100',
    filter: '',
    flop: 0,
    is_transparent: 0,
  };
}

const emptySlot = (slot: Layer): Layer => ({ ...slot, brightness: '100', contrast: '100', is_transparent: 0 });

/** The `file_data` string for the cart and the preview. */
export function buildFileData(design: Design, front: ReadonlyArray<PlacedPhoto | undefined>, inside: PlacedPhoto | undefined): string {
  const template = design.sides.map((side, i) => {
    if (!side.photo_objects) return side;
    const photos = i === 0 ? front : [inside];
    const photo_object = photosOf(side).map((slot, n) => (photos[n] ? placePhoto(slot, photos[n]) : emptySlot(slot)));
    return { ...side, photo_objects: { photo_object } };
  });
  return JSON.stringify({
    show_md: 0,
    ucd_data: { workspace_set: { workspace: { id: '0', caption: 'caption', template } } },
  });
}

/**
 * A JPEG or PNG's size as it is meant to be seen. Ink reports the stored size
 * but prints a phone photo turned by its EXIF orientation, so cropping by what
 * Ink reports cuts a sideways photo in the wrong place.
 */
export function uprightImageSize(bytes: Uint8Array): { width: number; height: number } {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = b.toString('latin1', 1, 4) === 'PNG' ? pngSize(b) : jpegSize(b);
  if (!size || !size.width || !size.height) {
    throw new McpToolError('ink-mcp: could not read the size of that photo.', { hint: 'Save it again as a JPEG or PNG.' });
  }
  return size;
}

function pngSize(b: Buffer) {
  return b.length >= 24 ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : undefined;
}

function jpegSize(b: Buffer) {
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return undefined;
  let turned = false;
  for (let at = 2; at + 9 <= b.length && b[at] === 0xff; ) {
    const marker = b[at + 1]!;
    const length = b.readUInt16BE(at + 2);
    if (length < 2 || marker === 0xda) return undefined;
    if (marker === 0xe1) turned ||= isTurned(b.subarray(at + 4, at + 2 + length));
    // Frame headers are C0 to CF, apart from the three tables in that range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = b.readUInt16BE(at + 5);
      const width = b.readUInt16BE(at + 7);
      return turned ? { width: height, height: width } : { width, height };
    }
    at += 2 + length;
  }
  return undefined;
}

/** Whether an EXIF block says the photo is shown on its side (orientation 5 to 8). */
function isTurned(app1: Buffer): boolean {
  if (app1.toString('latin1', 0, 6) !== 'Exif\0\0') return false;
  const tiff = app1.subarray(6);
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  try {
    const directory = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4);
    for (let i = 0; i < u16(directory); i++) {
      const entry = directory + 2 + i * 12;
      if (u16(entry) === 0x0112) return u16(entry + 8) >= 5 && u16(entry + 8) <= 8;
    }
  } catch {
    // Damaged EXIF: treat the photo as upright, as a viewer would.
  }
  return false;
}
