// Asking Ink to draw: a card's design, its message, and each side as a picture.
import type { InkClient } from '../client.js';
import {
  buildFileData,
  frontTextProbes,
  isCutOff,
  placeFrontText,
  readDesign,
  textRenderBody,
  type ColorPick,
  type Design,
  type Format,
  type TemplatesReply,
  type TextRender,
} from '../card-design.js';
import { refuse } from './_shared.js';

export function cardDrawing(client: InkClient) {
  const renderText = (body: Record<string, unknown>) => client.post<TextRender>('/design.ink_make_text2', body);

  async function loadDesign(categoryId: string, productId: string, format: Format, pick: ColorPick): Promise<Design> {
    const reply = await client.post<TemplatesReply>('/design.uucd_templates', {
      id: productId,
      subproduct_id: productId,
      category_id: categoryId,
    });
    return readDesign(reply, format, pick);
  }

  async function renderMessage(design: Design, message: string): Promise<{ render: TextRender; fits: boolean }> {
    const render = await renderText(textRenderBody(design, message));
    return { render, fits: !(await isCutOff(design, message, render, renderText)) };
  }

  /** A picture of one side, drawn by Ink from the exact data the cart would get. Throws if Ink cannot. */
  async function drawSide(cardId: string, design: Design, fileData: string, caption: string) {
    const reply = await client.post<{ preview_url?: unknown }>('/design.uucd_preview', {
      id: cardId,
      subproduct_id: cardId,
      design_id: design.designId,
      file_data: fileData,
      side: caption,
    });
    if (typeof reply?.preview_url !== 'string') {
      throw refuse(`Ink could not draw the "${caption}" side of this card`, 'Try again, or pick another card.');
    }
    return { type: 'image' as const, data: (await client.downloadImage(reply.preview_url)).toString('base64'), mimeType: 'image/png' };
  }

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
    const cutOff = async (fields: number[]): Promise<boolean> => {
      const [shown, whole] = await Promise.all(
        frontTextProbes(filled, fields).map((d) => drawSide(cardId, d, buildFileData(d, [], undefined), 'Front')),
      );
      return shown!.data !== whole!.data;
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

  return { loadDesign, renderMessage, fillFront, drawSide, drawAllSides };
}
