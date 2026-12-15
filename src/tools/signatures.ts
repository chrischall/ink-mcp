import { McpServer } from '@modelcontextprotocol/server';
import { CONFIRM_FLOW_SENTENCE, CONFIRM_INJECTION_RULE, confirmTokenParam, confirmWrite } from '@chrischall/mcp-utils';
import { z } from 'zod';
import { cardCache } from '../card-cache.js';
import type { InkClient } from '../client.js';
import { uprightImageSize, type PlacedPhoto } from '../card-design.js';
import { describeFile, photoFields, readPhoto } from '../photos.js';
import { familyMeta, jsonResponse, refuse } from './_shared.js';

// The signatures saved on the account. Each is a photo Ink already has, so one can sign a card without an upload.

interface SavedSignature {
  signature_id?: unknown;
  photo_id?: unknown;
  /** The original picture. */
  photo_url?: unknown;
}

async function readSignatures(client: InkClient): Promise<SavedSignature[]> {
  return (await client.post<{ signatures?: SavedSignature[] }>('/api/v1/signature/list', {}))?.signatures ?? [];
}

const withId = (saved: SavedSignature[], id: string) => saved.find((s) => String(s.signature_id) === id);

async function findSignature(client: InkClient, id: string): Promise<SavedSignature> {
  const found = withId(await readSignatures(client), id);
  if (!found) throw refuse(`no saved signature with id ${id}`, 'ink_list_signatures shows the saved ones.');
  return found;
}

/** A saved signature, ready to place on a card. */
export async function savedSignature(client: InkClient, id: string): Promise<PlacedPhoto> {
  const found = await findSignature(client, id);
  const photoId = String(found.photo_id);
  const size = await cardCache(client).photoSizes.read(photoId, async () =>
    uprightImageSize(await client.downloadImage(String(found.photo_url))),
  );
  return { id: photoId, ...size };
}

const picture = (bytes: Uint8Array) => ({
  type: 'image' as const,
  data: Buffer.from(bytes).toString('base64'),
  mimeType: 'image/png',
});

export function registerSignatureTools(server: McpServer, client: InkClient): void {
  server.registerTool(
    'ink_list_signatures',
    {
      description:
        'List the signatures saved on the Ink Cards account, with a picture of each in the same order. ' +
        'Pass a signature_id to ink_prepare_card to sign a card with it. Read-only.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: familyMeta('lookup', { aliases: ['my signature', 'saved signatures'] }),
    },
    async () => {
      const saved = await readSignatures(client);
      const result = jsonResponse({
        signatures: saved.map((s) => ({ signature_id: s.signature_id })),
        ...(saved.length === 0 ? { note: 'None saved. ink_save_signature saves one to use again.' } : {}),
      });
      return { ...result, content: [...result.content, ...(await Promise.all(saved.map(async (s) => picture(await client.downloadImage(String(s.photo_url))))))] };
    },
  );

  server.registerTool(
    'ink_save_signature',
    {
      description:
        "Save a picture of the user's own signature on their Ink Cards account, to sign cards with from then on. " +
        `${CONFIRM_FLOW_SENTENCE} ${CONFIRM_INJECTION_RULE}`,
      inputSchema: z.object({ ...photoFields, confirmToken: confirmTokenParam }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      _meta: familyMeta('change', { aliases: ['add signature', 'upload signature'] }),
    },
    async ({ path, blobKey, confirmToken }, ctx) => {
      const file = await readPhoto({ path, blobKey }, ['image/png']);
      const gate = await confirmWrite(ctx, {
        tool: 'ink_save_signature',
        action: 'ink.signature.create',
        summary: `Upload ${file.fileName} to Ink and save it as a signature on the account`,
        account: undefined,
        target: file.sha256,
        request: { method: 'POST', path: '/api/v1/signature/create', body: describeFile(file) },
        confirmToken,
      });
      if (gate) return gate;
      const photo_id = await client.uploadPhoto(file);
      const made = await client.post<{ signature?: SavedSignature }>('/api/v1/signature/create', { photo_id });
      const saved = withId(await readSignatures(client), String(made?.signature?.signature_id));
      if (!saved) throw refuse('Ink accepted the signature, but it is not in the saved ones', 'Check ink_list_signatures before trying again.');
      const shown = picture(file.bytes); // before release(), which lets go of the file
      await file.release();
      const result = jsonResponse({ saved: true, signature_id: saved.signature_id });
      return { ...result, content: [...result.content, shown] };
    },
  );

  server.registerTool(
    'ink_delete_signature',
    {
      description:
        'Delete a signature saved on the Ink Cards account. It cannot be restored, only saved again. ' +
        `${CONFIRM_FLOW_SENTENCE} ${CONFIRM_INJECTION_RULE}`,
      inputSchema: z.object({
        signature_id: z.union([z.string(), z.number()]).describe('The signature_id from ink_list_signatures.'),
        confirmToken: confirmTokenParam,
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      _meta: familyMeta('change', { aliases: ['remove signature'] }),
    },
    async ({ signature_id, confirmToken }, ctx) => {
      const id = String(signature_id);
      await findSignature(client, id);
      const gate = await confirmWrite(ctx, {
        tool: 'ink_delete_signature',
        action: 'ink.signature.delete',
        summary: `Delete saved signature ${id} from the Ink account`,
        account: undefined,
        target: id,
        request: { method: 'POST', path: '/api/v1/signature/delete', body: { signature_id: id } },
        confirmToken,
      });
      if (gate) return gate;
      await client.post('/api/v1/signature/delete', { signature_id: id });
      const left = await readSignatures(client);
      if (withId(left, id)) throw refuse('Ink said it deleted the signature, but it is still saved', 'Try again.');
      return jsonResponse({ deleted: true, signature_id: id, left: left.length });
    },
  );
}
