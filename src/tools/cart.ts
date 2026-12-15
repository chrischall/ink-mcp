import { McpServer } from '@modelcontextprotocol/server';
import {
  CONFIRM_FLOW_SENTENCE,
  CONFIRM_INJECTION_RULE,
  confirmTokenParam,
  confirmWrite,
  messageOf as messageOfError,
} from '@chrischall/mcp-utils';
import { z } from 'zod';
import { cardCache } from '../card-cache.js';
import type { InkClient } from '../client.js';
import { buildFileData, formatOf, placeFrontText, placeMessage, placeSignature, type PlacedPhoto } from '../card-design.js';
import { uprightImageSize } from '../photos.js';
import { cardDrawing } from './card-drawing.js';
import { familyMeta, idText, jsonResponse, refuse, usd } from './_shared.js';

// Showing the Ink cart and taking a card out of it. The Ink app has no screen for this cart.

interface CartItem {
  item_id?: unknown;
  title?: unknown;
  template_name?: unknown;
  price?: unknown;
  quantity?: unknown;
  subproduct_id?: unknown;
  subproduct_category_id?: unknown;
  /** The color's style id; 0 is the default. */
  subproduct_option_id?: unknown;
  media_areas?: Array<{ placement?: unknown; message?: unknown; photo_id?: unknown; photo_url?: unknown }>;
}

export const NOT_ORDERED = 'Not ordered. The Ink app does not show this cart and this server cannot check out.';

const messageOf = (item: CartItem): string =>
  String(item.media_areas?.find((a) => a.placement === 'message')?.message ?? '');

/** The front text by field. The cart leaves empty fields out. */
const frontTextOf = (item: CartItem): Map<number, string> =>
  new Map(
    (item.media_areas ?? []).flatMap((a): Array<[number, string]> => {
      const field = /^frontmessage_(\d+)$/.exec(String(a.placement));
      return field ? [[Number(field[1]), String(a.message)]] : [];
    }).sort(([a], [b]) => a - b),
  );

const describeCartItem = (item: CartItem) => ({
  item_id: item.item_id,
  card: item.title,
  format: formatOf(item.template_name) ?? item.template_name,
  message: messageOf(item),
  ...(frontTextOf(item).size > 0 ? { front_text: [...frontTextOf(item).values()] } : {}),
  photos: (item.media_areas ?? []).filter((a) => a.photo_id && a.placement !== 'sign').length,
  signed: (item.media_areas ?? []).some((a) => a.photo_id && a.placement === 'sign'),
  quantity: item.quantity,
  price_usd: usd(item.price),
});

export async function readCart(client: InkClient): Promise<CartItem[]> {
  return (await client.get<{ items?: CartItem[] }>('/cart'))?.items ?? [];
}

export function registerCartTools(server: McpServer, client: InkClient): void {
  const { loadDesign, drawMessage, drawAllSides } = cardDrawing(client);
  const { photoSizes } = cardCache(client);

  /**
   * Draw a card that is already in the cart. The cart does not return the
   * design it was sent, but it does return the card, the format, the color,
   * the texts and which picture goes where, and that is all this server puts in one.
   */
  async function drawCartItem(item: CartItem) {
    const format = formatOf(item.template_name);
    if (!format) throw refuse('cannot draw this kind of item', 'Only flat, folded and classic cards can be drawn.');
    const cardId = String(item.subproduct_id);
    const empty = await loadDesign(String(item.subproduct_category_id), cardId, format, {
      styleId: String(item.subproduct_option_id),
    });
    const texts = frontTextOf(item);
    const design = placeFrontText(empty, empty.frontText.map((_, i) => texts.get(i) ?? ''));
    const message = messageOf(item);
    const render = await drawMessage(design, message); // whether it fits was settled before it went in the cart
    const photoAt = async (placement: string): Promise<PlacedPhoto | undefined> => {
      const area = item.media_areas?.find((a) => a.placement === placement);
      if (!area?.photo_id) return undefined;
      // The size Ink links to has lost its EXIF orientation; the original (size 0) keeps it.
      const original = String(area.photo_url).replace(/\.\d+\.\d+\.\d+\.(\w+)$/, '.0.0.0.$1');
      if (!/\.0\.0\.0\.\w+$/.test(original)) throw refuse('could not read a photo on this card', 'The card itself is still in the cart.');
      const id = String(area.photo_id);
      return { id, ...(await photoSizes.read(id, async () => uprightImageSize(await client.downloadImage(original)))) };
    };
    const front = [];
    for (const i of design.photoSlots.keys()) front.push(await photoAt(`front_${i}`)); // one at a time: originals are large
    const signature = await photoAt('sign');
    const placed = placeMessage(signature ? placeSignature(design, signature) : design, message, render);
    return drawAllSides(cardId, placed, buildFileData(placed, front, await photoAt('i_i_0')));
  }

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
                'differ: the cart reply leaves out its photo crops.',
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
        item_id: idText.describe('The item_id from ink_get_cart.'),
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
}
