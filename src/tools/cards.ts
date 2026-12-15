import { McpServer } from '@modelcontextprotocol/server';
import {
  CONFIRM_FLOW_SENTENCE,
  CONFIRM_INJECTION_RULE,
  McpToolError,
  confirmTokenParam,
  confirmWrite,
  messageOf as messageOfError,
} from '@chrischall/mcp-utils';
import { registerUploadSlotsTool } from '@chrischall/mcp-utils/export';
import { z } from 'zod';
import type { InkClient } from '../client.js';
import {
  FORMATS,
  buildFileData,
  formatOf,
  isCutOff,
  placeMessage,
  readDesign,
  textRenderBody,
  uprightImageSize,
  type Design,
  type Format,
  type PlacedPhoto,
  type TemplatesReply,
  type TextRender,
} from '../card-design.js';
import { MAX_PHOTO_BYTES, PHOTO_MIME_TYPES, UPLOAD_SLOT_TOOL, readPhoto } from '../photos.js';
import { familyMeta, jsonResponse } from './_shared.js';

// Previewing a card, putting one in the Ink cart, and showing or emptying that cart. The cart is as far as
// this server goes: the one price check is in delivery.ts, and ordering and payment are never called.

interface Card {
  id: string;
  name: string;
}

interface CartItem {
  item_id?: unknown;
  title?: unknown;
  template_name?: unknown;
  price?: unknown;
  quantity?: unknown;
  subproduct_id?: unknown;
  subproduct_category_id?: unknown;
  media_areas?: Array<{ placement?: unknown; message?: unknown; photo_id?: unknown; photo_url?: unknown }>;
}

const cardInput = {
  category_id: z.union([z.string(), z.number()]).describe("The card's category id, from ink_search_cards."),
  product_id: z.union([z.string(), z.number()]).describe('The card id, from ink_search_cards.'),
  format: z
    .enum(FORMATS)
    .default('flat')
    .describe('flat (premium, message on the back), folded (premium, message inside), or classic (postcard style, the cheapest).'),
  message: z
    .string()
    .trim()
    .min(1)
    .describe('The message to print, exactly as it should read. Line breaks are kept. ink_list_message_ideas has suggestions.'),
};

const photoInput = z.object({
  path: z.string().optional().describe('Local install: a JPEG or PNG in the upload folder (INK_UPLOAD_DIR, default ~/Downloads/ink-mcp).'),
  blobKey: z.string().optional().describe(`Hosted connector: the blobKey from ${UPLOAD_SLOT_TOOL}, after the photo was PUT to it.`),
});

function refuse(message: string, hint: string): McpToolError {
  return new McpToolError(`ink-mcp: ${message}`, { hint });
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function registerCardTools(server: McpServer, client: InkClient): void {
  const renderText = (body: Record<string, unknown>) => client.post<TextRender>('/design.ink_make_text2', body);

  async function loadCard(categoryId: string, productId: string, format: Format): Promise<{ card: Card; design: Design }> {
    const list = await client.post<{ products?: Array<{ id?: unknown; name?: unknown }> }>('/product/list', {
      category_id: categoryId,
    });
    const found = list?.products?.find((p) => String(p.id) === productId);
    if (!found) {
      throw refuse(`no card ${productId} in category ${categoryId}`, 'Find both ids with ink_search_cards; a card lives under one category.');
    }
    return { card: { id: productId, name: String(found.name) }, design: await loadDesign(categoryId, productId, format) };
  }

  async function loadDesign(categoryId: string, productId: string, format: Format): Promise<Design> {
    const reply = await client.post<TemplatesReply>('/design.uucd_templates', {
      id: productId,
      subproduct_id: productId,
      category_id: categoryId,
    });
    return readDesign(reply, format);
  }

  async function renderMessage(design: Design, message: string): Promise<{ render: TextRender; fits: boolean }> {
    const render = await renderText(textRenderBody(design, message));
    return { render, fits: !(await isCutOff(design, message, render, renderText)) };
  }

  /** A picture of one side, drawn by Ink from the exact data the cart would get. Throws if Ink cannot. */
  async function drawSide(card: Pick<Card, 'id'>, design: Design, fileData: string, caption: string) {
    const reply = await client.post<{ preview_url?: unknown }>('/design.uucd_preview', {
      id: card.id,
      subproduct_id: card.id,
      design_id: design.designId,
      file_data: fileData,
      side: caption,
    });
    if (typeof reply?.preview_url !== 'string') {
      throw refuse(`Ink could not draw the "${caption}" side of this card`, 'Try again, or pick another card.');
    }
    return { type: 'image' as const, data: (await client.downloadImage(reply.preview_url)).toString('base64'), mimeType: 'image/png' };
  }

  async function drawAllSides(card: Pick<Card, 'id'>, design: Design, fileData: string) {
    const pictures = [];
    for (const side of design.sides) pictures.push(await drawSide(card, design, fileData, side.caption));
    return pictures;
  }

  /**
   * Draw a card that is already in the cart. The cart does not return the
   * design it was sent, but it does return the card, the format, the message
   * and which photo is in which slot, and that is all this server puts in one.
   */
  async function drawCartItem(item: CartItem) {
    const format = formatOf(item.template_name);
    if (!format) throw refuse('cannot draw this kind of item', 'Only flat, folded and classic cards can be drawn.');
    const card = { id: String(item.subproduct_id) };
    const design = await loadDesign(String(item.subproduct_category_id), card.id, format);
    const message = messageOf(item);
    const { render } = await renderMessage(design, message);
    const photoAt = async (placement: string): Promise<PlacedPhoto | undefined> => {
      const area = item.media_areas?.find((a) => a.placement === placement);
      if (!area?.photo_id) return undefined;
      // The size Ink links to has lost its EXIF orientation; the original (size 0) keeps it.
      const original = String(area.photo_url).replace(/\.\d+\.\d+\.\d+\.(\w+)$/, '.0.0.0.$1');
      if (!/\.0\.0\.0\.\w+$/.test(original)) throw refuse('could not read a photo on this card', 'The card itself is still in the cart.');
      const bytes = await client.downloadImage(original);
      return { id: String(area.photo_id), ...uprightImageSize(bytes) };
    };
    const front = [];
    for (const i of design.photoSlots.keys()) front.push(await photoAt(`front_${i}`)); // one at a time: originals are large
    const placed = placeMessage(design, message, render);
    return drawAllSides(card, placed, buildFileData(placed, front, await photoAt('i_i_0')));
  }

  const describe = (card: Card, design: Design, format: Format) => ({
    card: card.name,
    format,
    photo_slots: design.photoSlots,
    ...(design.hasInsidePhoto ? { inside_photo: 'optional' } : {}),
    ...(design.blankFrontText.length > 0
      ? {
          front_text_left_blank: design.blankFrontText,
          front_text_note: 'This card has text fields on the front that this server cannot fill; they print empty.',
        }
      : {}),
  });

  server.registerTool(
    'ink_preview_message',
    {
      description:
        "Show how a message will look on an Ink card, as Ink itself renders it: a picture of the message side in the card's " +
        'font, the size Ink shrank it to, and whether it all fits. Also lists the photo slots to fill. Changes nothing ' +
        'in the account. Use it to settle the wording before ink_prepare_card.',
      inputSchema: z.object(cardInput),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: familyMeta('lookup', { aliases: ['preview card', 'card message', 'does my message fit'] }),
    },
    async ({ category_id, product_id, format, message }) => {
      const { card, design } = await loadCard(String(category_id), String(product_id), format);
      const { render, fits } = await renderMessage(design, message);
      const info = { ...describe(card, design, format), fits, font_size: Number(render.size) };
      if (!fits) {
        return jsonResponse({ ...info, note: 'Too long even at the smallest size: Ink would cut off the end. Shorten it.' });
      }
      const placed = placeMessage(design, message, render);
      const picture = await drawSide(card, design, buildFileData(placed, [], undefined), design.messageSide.caption);
      const result = jsonResponse(info);
      return { ...result, content: [...result.content, picture] };
    },
  );

  server.registerTool(
    'ink_prepare_card',
    {
      description:
        'Put a finished card (design, message and photos) in the Ink Cards cart. It stops there: it does not choose ' +
        'recipients, order or pay, and nothing in this server can. It replaces whatever is in the cart. ' +
        'Photos are uploaded to Ink only after confirmation. Returns a picture of every side. ' +
        'The Ink app does not show this cart (ink_get_cart does), so tell the user they cannot check out from there. ' +
        'Run ink_preview_message first to agree the wording. ' +
        `${CONFIRM_FLOW_SENTENCE} ${CONFIRM_INJECTION_RULE}`,
      inputSchema: z.object({
        ...cardInput,
        photos: z
          .array(photoInput)
          .max(20)
          .default([])
          .describe('One photo for each slot on the front, in slot order. ink_preview_message lists the slots and where each one is. Each is cropped to fill its slot.'),
        inside_photo: photoInput.optional().describe('Folded cards only: a photo for the inside. Leave out to keep it blank.'),
        confirmToken: confirmTokenParam,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      _meta: familyMeta('change', { aliases: ['make a card', 'add card to cart', 'create card'] }),
    },
    async ({ category_id, product_id, format, message, photos, inside_photo, confirmToken }, ctx) => {
      const { card, design } = await loadCard(String(category_id), String(product_id), format);
      if (photos.length !== design.photoSlots.length) {
        throw refuse(
          `this card needs ${plural(design.photoSlots.length, 'photo')} on the front, and got ${photos.length}`,
          'Pass one photo per slot, in order.',
        );
      }
      if (inside_photo && !design.hasInsidePhoto) {
        throw refuse(`a ${format} card has no inside photo`, 'Leave inside_photo out, or use format "folded".');
      }
      const refs = inside_photo ? [...photos, inside_photo] : photos;
      const files = await Promise.all(refs.map(readPhoto));
      const sizes = files.map((f) => uprightImageSize(f.bytes));

      const { render, fits } = await renderMessage(design, message);
      if (!fits) {
        throw refuse('the message is too long for this card, and Ink would cut off the end', 'Shorten it; ink_preview_message shows what fits.');
      }
      const replaced = await readCart(client);

      const gate = await confirmWrite(ctx, {
        tool: 'ink_prepare_card',
        action: 'ink.cart.replace',
        summary:
          `Put "${card.name}" (${format}) in the Ink cart` +
          (files.length > 0 ? `, uploading ${plural(files.length, 'photo')} to Ink` : '') +
          (replaced.length > 0 ? `. This REPLACES what is in the cart: ${replaced.map((i) => i.title).join(', ')}` : ''),
        account: undefined,
        target: card.id,
        request: {
          method: 'POST',
          path: '/cart',
          body: {
            card: card.name,
            format,
            message,
            photos: files.map((f) => ({ file: f.fileName, size_bytes: f.sizeBytes, sha256: f.sha256 })),
            replaces: replaced.map((i) => ({ item_id: i.item_id, title: i.title })),
          },
        },
        confirmToken,
      });
      if (gate) return gate;

      const uploaded = [];
      for (const [i, file] of files.entries()) uploaded.push({ id: await client.uploadPhoto(file), ...sizes[i]! });
      const front = uploaded.slice(0, photos.length);
      const inside = uploaded[photos.length];

      // Ink's cart accepts broken designs, so the card has to render before it is sent.
      const placed = placeMessage(design, message, render);
      const fileData = buildFileData(placed, front, inside);
      const pictures = await drawAllSides(card, placed, fileData);

      const text = placed.messageSide.text_objects!.text_object[0]!;
      const added = await client.post<{ item_id?: unknown }>('/cart', {
        template: design.template,
        subproduct_id: card.id,
        category_id: String(category_id),
        item_type: 'cards',
        quantity: '1',
        style_id: '0',
        clear_cart: true,
        display_all_pids: false,
        is_magic_message: 0,
        message,
        message_alignment: 0,
        message_font_color: `#${text.color}`,
        message_font_name: String(text.font).replace(/\.\w+$/, ''),
        message_font_size: Number(render.size).toFixed(6),
        message_font_type: '',
        message_font_id: '',
        message_photo_id: '',
        signature_photo_id: '',
        customization_finish_id: '0',
        customization_diecut_id: '0',
        ucd_die_cut_id: '0',
        file_data: fileData,
        custom_messages: [],
        front_images_photo_ids: front.map((p) => p.id),
        front_images_additional_params: [],
        inner_images_photo_ids: [inside?.id ?? null],
        inner_image_message_photo_ids: [],
        inner_messages: [],
        front_messages: [],
        layer_colors: [],
      });

      const item = (await readCart(client)).find((i) => String(i.item_id) === String(added?.item_id));
      if (!item) {
        throw refuse('Ink accepted the card, but it is not in the cart', 'Run ink_prepare_card again; it replaces whatever is there.');
      }
      for (const file of files) await file.release();

      const result = jsonResponse({
        in_cart: true,
        item_id: item.item_id,
        ...describe(card, design, format),
        price_usd: Number(item.price) / 100,
        next: NOT_ORDERED,
      });
      return { ...result, content: [...result.content, ...pictures] };
    },
  );

  server.registerTool(
    'ink_get_cart',
    {
      description:
        'Show what is in the Ink Cards cart: each card with its message, format and price, and a picture of every side. ' +
        'The Ink app has no screen for this cart, so this is the way to see it. Read-only.',
      inputSchema: z.object({
        pictures: z.boolean().default(true).describe('false returns the details only, which is faster.'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: familyMeta('lookup', { aliases: ['show cart', 'view cart', 'what is in my cart'] }),
    },
    async ({ pictures }) => {
      const items = await readCart(client);
      if (items.length === 0) return jsonResponse({ cards: [], note: 'The cart is empty.' });
      const drawn = [];
      const cards = [];
      for (const item of items) {
        const card = describeCartItem(item);
        if (!pictures) {
          cards.push(card);
          continue;
        }
        try {
          drawn.push(...(await drawCartItem(item)));
          cards.push(card);
        } catch (err) {
          cards.push({ ...card, no_picture: messageOfError(err) });
        }
      }
      const result = jsonResponse({
        cards,
        ...(drawn.length > 0
          ? {
              pictures:
                'Drawn by Ink from what the cart holds, one per side. A card made in the Ink app may ' +
                'differ: its own photo crops, color and signature are not in the cart reply.',
            }
          : {}),
        note: NOT_ORDERED,
      });
      return { ...result, content: [...result.content, ...drawn] };
    },
  );

  server.registerTool(
    'ink_remove_from_cart',
    {
      description:
        'Take a card out of the Ink Cards cart. The card cannot be restored, only prepared again. ' +
        `${CONFIRM_FLOW_SENTENCE} ${CONFIRM_INJECTION_RULE}`,
      inputSchema: z.object({
        item_id: z.string().min(1).describe('The item_id from ink_get_cart.'),
        confirmToken: confirmTokenParam,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      _meta: familyMeta('change', { aliases: ['empty cart', 'clear cart', 'delete from cart'] }),
    },
    async ({ item_id, confirmToken }, ctx) => {
      const inCart = (items: CartItem[]) => items.find((i) => String(i.item_id) === item_id);
      const item = inCart(await readCart(client));
      if (!item) throw refuse(`no item ${item_id} in the cart`, 'ink_get_cart lists what is there.');
      const gate = await confirmWrite(ctx, {
        tool: 'ink_remove_from_cart',
        action: 'ink.cart.remove',
        summary: `Remove "${item.title}" from the Ink cart`,
        account: undefined,
        target: item_id,
        request: { method: 'DELETE', path: '/cart', query: { item_id } },
        confirmToken,
      });
      if (gate) return gate;
      await client.delete('/cart', { item_id });
      const left = await readCart(client);
      if (inCart(left)) throw refuse('Ink said it removed the card, but it is still in the cart', 'Try again.');
      return jsonResponse({ removed: true, item_id, card: item.title, left_in_cart: left.length });
    },
  );

  registerUploadSlotsTool(server, {
    name: UPLOAD_SLOT_TOOL,
    consumers: 'ink_prepare_card (`photos[].blobKey` or `inside_photo.blobKey`); the stored copy is deleted once the card is in the cart',
    allowedMime: PHOTO_MIME_TYPES,
    maxBytes: MAX_PHOTO_BYTES,
    noStoreHint: 'On a local install, put the photo in the upload folder (INK_UPLOAD_DIR) and pass its `path` instead.',
    _meta: familyMeta('change', { aliases: ['upload photo'] }),
  });
}

const NOT_ORDERED = 'Not ordered. The Ink app does not show this cart and this server cannot check out.';

const messageOf = (item: CartItem): string =>
  String(item.media_areas?.find((a) => a.placement === 'message')?.message ?? '');

const describeCartItem = (item: CartItem) => ({
  item_id: item.item_id,
  card: item.title,
  format: formatOf(item.template_name) ?? item.template_name,
  message: messageOf(item),
  photos: (item.media_areas ?? []).filter((a) => a.photo_id).length,
  quantity: item.quantity,
  price_usd: Number(item.price) / 100,
});

export async function readCart(client: InkClient): Promise<CartItem[]> {
  return (await client.get<{ items?: CartItem[] }>('/cart'))?.items ?? [];
}
