import { McpServer } from '@modelcontextprotocol/server';
import {
  CONFIRM_FLOW_SENTENCE,
  CONFIRM_INJECTION_RULE,
  confirmTokenParam,
  confirmWrite,
} from '@chrischall/mcp-utils';
import { registerUploadSlotsTool } from '@chrischall/mcp-utils/export';
import { z } from 'zod';
import { cardCache } from '../card-cache.js';
import type { InkClient } from '../client.js';
import {
  FORMATS,
  buildFileData,
  frontTexts,
  placeMessage,
  placeSignature,
  uprightImageSize,
  type Design,
  type Format,
} from '../card-design.js';
import { MAX_PHOTO_BYTES, PHOTO_MIME_TYPES, UPLOAD_SLOT_TOOL, describeFile, photoFields, readPhoto } from '../photos.js';
import { cardDrawing } from './card-drawing.js';
import { NOT_ORDERED, readCart } from './cart.js';
import { savedSignature } from './signatures.js';
import { familyMeta, jsonResponse, refuse, usd } from './_shared.js';

// Previewing a card and putting one in the Ink cart. cart.ts shows and empties that cart, and delivery.ts
// prices it. That is as far as this server goes: ordering and payment are never called.

interface Card {
  id: string;
  name: string;
}

const cardInput = {
  category_id: z.union([z.string(), z.number()]).describe("The card's category id, from ink_search_cards."),
  product_id: z.union([z.string(), z.number()]).describe('The card id, from ink_search_cards.'),
  format: z
    .enum(FORMATS)
    .default('flat')
    .describe('flat (premium, message on the back), folded (premium, message inside), or classic (postcard style, the cheapest).'),
  color: z
    .string()
    .optional()
    .describe("One of the card's colors, by name; ink_preview_message lists them. On some cards the choices are wordings instead. Leave out for Ink's default."),
  message: z
    .string()
    .trim()
    .min(1)
    .describe('The message to print, exactly as it should read. Line breaks are kept. ink_list_message_ideas has suggestions.'),
  front_text: z
    .array(z.string().trim().refine((t) => !/[\r\n]|\\n/.test(t), 'Ink prints one line per field, so leave out line breaks'))
    .max(20)
    .optional()
    .describe('Text for the front, on cards with front_text_fields: one for each field, in that order, each on one line. "" leaves a field empty.'),
};

const photoInput = z.object(photoFields);

const signatureInput = photoInput.extend({
  signature_id: z.union([z.string(), z.number()]).optional().describe('A saved signature, from ink_list_signatures. Use it instead of path or blobKey.'),
});

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function registerCardTools(server: McpServer, client: InkClient): void {
  const { loadDesign, renderMessage, fillFront, drawSide, drawAllSides } = cardDrawing(client);
  const cache = cardCache(client);

  async function loadCard(categoryId: string, productId: string, format: Format, color: string | undefined): Promise<{ card: Card; design: Design }> {
    const missing = () =>
      refuse(`no card ${productId} in category ${categoryId}`, 'Find both ids with ink_search_cards; a card lives under one category.');
    const names = await cache.names.read(categoryId, async () => {
      const list = await client.post<{ products?: Array<{ id?: unknown; name?: unknown }> }>('/product/list', {
        category_id: categoryId,
      });
      const products = list?.products ?? [];
      if (products.length === 0) throw missing(); // thrown here, so an empty answer is not kept
      return new Map(products.map((p) => [String(p.id), String(p.name)]));
    });
    const name = names.get(productId);
    if (name === undefined) throw missing();
    return { card: { id: productId, name }, design: await loadDesign(categoryId, productId, format, { color }) };
  }

  const describe = (card: Card, design: Design, format: Format) => ({
    card: card.name,
    format,
    ...(design.colors.length > 0 ? { color: design.color, colors: design.colors } : {}),
    photo_slots: design.photoSlots,
    ...(design.hasInsidePhoto ? { inside_photo: 'optional' } : {}),
    ...(design.frontText.length > 0 ? { front_text_fields: design.frontText, front_text: frontTexts(design) } : {}),
    ...(frontTexts(design).includes('') ? { front_text_note: 'The empty front text fields print blank. Fill them with front_text.' } : {}),
  });

  server.registerTool(
    'ink_preview_message',
    {
      description:
        "Show how a message will look on an Ink card, as Ink itself renders it: a picture of the message side in the card's " +
        'font, the size Ink shrank it to, and whether it all fits. Also lists the colors to choose from and the photo slots and front text ' +
        'fields to fill, and with color or front_text returns a picture of the front too. Changes nothing in the account. Use it to settle the wording before ink_prepare_card.',
      inputSchema: z.object(cardInput),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: familyMeta('lookup', { aliases: ['preview card', 'card message', 'does my message fit'] }),
    },
    async ({ category_id, product_id, format, color, message, front_text }) => {
      const { card, design: empty } = await loadCard(String(category_id), String(product_id), format, color);
      const design = front_text ? await fillFront(card.id, empty, front_text) : empty;
      const { render, fits } = await renderMessage(design, message);
      const info = { ...describe(card, design, format), fits, font_size: Number(render.size) };
      if (!fits) {
        return jsonResponse({ ...info, note: 'Too long even at the smallest size: Ink would cut off the end. Shorten it.' });
      }
      const placed = placeMessage(design, message, render);
      const fileData = buildFileData(placed, [], undefined);
      const showFront = front_text !== undefined || color !== undefined;
      const captions = [...(showFront ? ['Front'] : []), design.messageSide.caption];
      const pictures = [];
      for (const caption of captions) pictures.push(await drawSide(card.id, design, fileData, caption));
      const result = jsonResponse({
        ...info,
        ...(showFront && design.photoSlots.length > 0
          ? { front_picture: 'Drawn without the photos, so light text over a photo may not show here.' }
          : {}),
      });
      return { ...result, content: [...result.content, ...pictures] };
    },
  );

  server.registerTool(
    'ink_prepare_card',
    {
      description:
        'Put a finished card (design, color, message, front text, photos and signature) in the Ink Cards cart. It stops there: it does not choose ' +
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
        signature: signatureInput
          .optional()
          .describe("A picture of the sender's signature, printed under the message: a saved one, or a PNG cropped close to the ink, because blank space around it makes it print smaller. Best on a see-through background: a white one can show as a pale box on a tinted card."),
        confirmToken: confirmTokenParam,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      _meta: familyMeta('change', { aliases: ['make a card', 'add card to cart', 'create card'] }),
    },
    async ({ category_id, product_id, format, color, message, front_text, photos, inside_photo, signature, confirmToken }, ctx) => {
      const { card, design: empty } = await loadCard(String(category_id), String(product_id), format, color);
      if (photos.length !== empty.photoSlots.length) {
        throw refuse(
          `this card needs ${plural(empty.photoSlots.length, 'photo')} on the front, and got ${photos.length}`,
          'Pass one photo per slot, in order.',
        );
      }
      if (inside_photo && !empty.hasInsidePhoto) {
        throw refuse(`a ${format} card has no inside photo`, 'Leave inside_photo out, or use format "folded".');
      }
      if (signature && !empty.signatureBox) throw refuse('this card has no place for a signature', 'Leave signature out.');
      const refs = inside_photo ? [...photos, inside_photo] : photos;
      const pictures = await Promise.all(refs.map((ref) => readPhoto(ref)));
      const { signature_id, ...file } = signature ?? {};
      if (signature_id !== undefined && (file.path ?? file.blobKey) !== undefined) {
        throw refuse('got both a saved signature and a picture of one', 'Pass signature_id, or path or blobKey, but not both.');
      }
      const saved = signature_id === undefined ? undefined : await savedSignature(client, String(signature_id));
      const signed = signature && !saved ? await readPhoto(file, ['image/png']) : undefined;
      const files = signed ? [...pictures, signed] : pictures;
      const sizes = files.map((f) => uprightImageSize(f.bytes));

      const design = front_text ? await fillFront(card.id, empty, front_text) : empty;
      const { render, fits } = await renderMessage(design, message);
      if (!fits) {
        throw refuse('the message is too long for this card, and Ink would cut off the end', 'Shorten it; ink_preview_message shows what fits.');
      }
      const replaced = await readCart(client);

      const uploads = [...(pictures.length > 0 ? [plural(pictures.length, 'photo')] : []), ...(signed ? ['a signature'] : [])];
      const gate = await confirmWrite(ctx, {
        tool: 'ink_prepare_card',
        action: 'ink.cart.replace',
        summary:
          `Put "${card.name}" (${format}) in the Ink cart` +
          (uploads.length > 0 ? `, uploading ${uploads.join(' and ')} to Ink` : '') +
          (saved ? ', signed with the saved signature' : '') +
          (replaced.length > 0 ? `. This REPLACES what is in the cart: ${replaced.map((i) => i.title).join(', ')}` : ''),
        account: undefined,
        target: card.id,
        request: {
          method: 'POST',
          path: '/cart',
          body: {
            card: card.name,
            format,
            ...(design.colors.length > 0 ? { color: design.color } : {}),
            message,
            front_text: frontTexts(design),
            photos: pictures.map(describeFile),
            ...(signed ? { signature: describeFile(signed) } : {}),
            ...(saved ? { signature: { signature_id } } : {}),
            replaces: replaced.map((i) => ({ item_id: i.item_id, title: i.title })),
          },
        },
        confirmToken,
      });
      if (gate) return gate;

      const uploaded = [];
      for (const [i, file] of files.entries()) {
        const id = await client.uploadPhoto(file);
        uploaded.push({ id, ...sizes[i]! });
        await cache.photoSizes.read(id, async () => sizes[i]!); // so ink_get_cart need not download it
      }
      const front = uploaded.slice(0, photos.length);
      const inside = inside_photo ? uploaded[photos.length] : undefined;
      const sign = signed ? uploaded.at(-1) : saved;

      // Ink's cart accepts broken designs, so the card has to render before it is sent.
      const placed = placeMessage(sign ? placeSignature(design, sign) : design, message, render);
      const fileData = buildFileData(placed, front, inside);
      const sides = await drawAllSides(card.id, placed, fileData);

      const text = placed.messageSide.text_objects!.text_object[0]!;
      const added = await client.post<{ item_id?: unknown }>('/cart', {
        template: design.template,
        subproduct_id: card.id,
        category_id: String(category_id),
        item_type: 'cards',
        quantity: '1',
        style_id: design.styleId,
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
        signature_photo_id: sign?.id ?? '',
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
        front_messages: frontTexts(design),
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
        price_usd: usd(item.price),
        next: NOT_ORDERED,
      });
      return { ...result, content: [...result.content, ...sides] };
    },
  );

  registerUploadSlotsTool(server, {
    name: UPLOAD_SLOT_TOOL,
    consumers: 'ink_save_signature, or ink_prepare_card (`photos[].blobKey`, `inside_photo.blobKey` or `signature.blobKey`); the stored copy is deleted once it is used',
    allowedMime: PHOTO_MIME_TYPES,
    maxBytes: MAX_PHOTO_BYTES,
    noStoreHint: 'On a local install, put the photo in the upload folder (INK_UPLOAD_DIR) and pass its `path` instead.',
    _meta: familyMeta('change', { aliases: ['upload photo'] }),
  });
}
