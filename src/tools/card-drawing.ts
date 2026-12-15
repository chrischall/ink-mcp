// Asking Ink to draw: a card's design, its message, and each side as a picture.
import { cardCache } from '../card-cache.js';
import type { InkClient } from '../client.js';
import {
  buildFileData,
  checkTemplates,
  frontTextProbes,
  isCutOff,
  placeFrontText,
  readDesign,
  renderedHeight,
  textRenderBody,
  type ColorPick,
  type Design,
  type Format,
  type TemplatesReply,
  type TextRender,
} from '../card-design.js';
import { refuse } from './_shared.js';

export function cardDrawing(client: InkClient) {
  const cache = cardCache(client);

  const renderText = (body: Record<string, unknown>): Promise<TextRender> =>
    cache.texts.read(body, async () => {
      const render = await client.post<TextRender>('/design.ink_make_text2', body);
      renderedHeight(render); // a reply with no picture in it must not be kept
      return render;
    });

  async function loadDesign(categoryId: string, productId: string, format: Format, pick: ColorPick): Promise<Design> {
    const reply = await cache.designs.read([categoryId, productId], async () =>
      checkTemplates(
        await client.post<TemplatesReply>('/design.uucd_templates', {
          id: productId,
          subproduct_id: productId,
          category_id: categoryId,
        }),
      ),
    );
    return readDesign(reply, format, pick);
  }

  const drawMessage = (design: Design, message: string): Promise<TextRender> => renderText(textRenderBody(design, message));

  async function renderMessage(design: Design, message: string): Promise<{ render: TextRender; fits: boolean }> {
    const render = await drawMessage(design, message);
    return { render, fits: !(await isCutOff(design, message, render, renderText)) };
  }

  const sideBody = (cardId: string, design: Design, fileData: string, caption: string) => ({
    id: cardId,
    subproduct_id: cardId,
    design_id: design.designId,
    file_data: fileData,
    side: caption,
  });

  async function draw(body: ReturnType<typeof sideBody>) {
    let url: unknown;
    try {
      url = (await client.post<{ preview_url?: unknown }>('/design.uucd_preview', body))?.preview_url;
    } finally {
      // The design or the rendered text may be too old for Ink, so the next try must read them again.
      if (typeof url !== 'string') {
        cache.designs.clear();
        cache.texts.clear();
      }
    }
    if (typeof url !== 'string') {
      throw refuse(`Ink could not draw the "${body.side}" side of this card`, 'Try again, or pick another card.');
    }
    return { type: 'image' as const, data: (await client.downloadImage(url)).toString('base64'), mimeType: 'image/png' };
  }

  /**
   * A picture of one side, drawn by Ink from the exact data the cart would get. Throws if Ink cannot.
   * Never cached: the cart takes anything, so this is the only proof that Ink can draw the card.
   */
  const drawSide = (cardId: string, design: Design, fileData: string, caption: string) =>
    draw(sideBody(cardId, design, fileData, caption));

  /** Fill the front text fields, and refuse any text that Ink would cut off. */
  async function fillFront(cardId: string, design: Design, texts: string[]): Promise<Design> {
    if (texts.length !== design.frontText.length) {
      throw refuse(
        `this card has ${design.frontText.length} front text fields, and got ${texts.length}`,
        design.frontText.length > 0
          ? `Pass one text per field, in this order ("" leaves one empty): ${design.frontText.join('; ')}.`
          : 'Leave front_text out.',
      );
    }
    const filled = placeFrontText(design, texts);
    const cutOff = (fields: number[]): Promise<boolean> => {
      const probes = frontTextProbes(filled, fields).map((d) => sideBody(cardId, d, buildFileData(d, [], undefined), 'Front'));
      return cache.frontChecks.read(probes, async () => {
        const [shown, whole] = await Promise.all(probes.map(draw));
        return shown!.data !== whole!.data;
      });
    };
    const used = [...texts.keys()].filter((i) => texts[i] !== '');
    if (used.length > 0 && (await cutOff(used))) {
      const long = [];
      for (const i of used) if (await cutOff([i])) long.push(`"${texts[i]}" (${design.frontText[i]})`);
      throw refuse(`too long for one line on the front, and Ink would cut off the end: ${long.join('; ')}`, 'Shorten it.');
    }
    return filled;
  }

  async function drawAllSides(cardId: string, design: Design, fileData: string) {
    const pictures = [];
    for (const side of design.sides) pictures.push(await drawSide(cardId, design, fileData, side.caption));
    return pictures;
  }

  return { loadDesign, drawMessage, renderMessage, fillFront, drawSide, drawAllSides };
}
