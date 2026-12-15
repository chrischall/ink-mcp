import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { callConfirmed, confirmPreview, createTestHarness, parseToolResult, textOf } from '@chrischall/mcp-utils/test';
import type { InkClient } from '../src/client.js';
import { registerSignatureTools } from '../src/tools/signatures.js';
import { png } from './_cards.js';

const entry = (id: number) => ({ signature_id: id, photo_id: id * 10, pen_size: 0, photo_url: `https://photos.test/${id}.0.0.0.png` });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ink-sign-'));
  process.env.INK_UPLOAD_DIR = dir;
  writeFileSync(join(dir, 'sign.png'), Buffer.from(png(1000, 100).split(',')[1]!, 'base64'));
});
afterEach(() => {
  delete process.env.INK_UPLOAD_DIR;
  rmSync(dir, { recursive: true, force: true });
});

async function open(saved: unknown[] | null, stuck = false) {
  const calls: Array<{ path: string; body?: any }> = [];
  const downloads: string[] = [];
  let list = saved;
  const client = {
    async post(path: string, body: any) {
      calls.push({ path, body });
      if (path.endsWith('/list')) return list === null ? null : { signatures: list };
      if (path.endsWith('/create')) {
        if (stuck) return null;
        list = [...(list ?? []), entry(7)];
        return { signature: entry(7) };
      }
      if (!stuck) list = list!.filter((s: any) => String(s.signature_id) !== body.signature_id);
      return {};
    },
    async uploadPhoto() {
      calls.push({ path: 'upload' });
      return '70';
    },
    downloadImage: async (url: string) => {
      downloads.push(url);
      return Buffer.from(url);
    },
  };
  const h = await createTestHarness((s) => registerSignatureTools(s, client as unknown as InkClient));
  return { h, calls, downloads, wrote: () => calls.map((c) => c.path).filter((p) => !p.endsWith('/list')) };
}
const shown = (r: unknown) =>
  (r as { content: Array<{ type: string; data?: string }> }).content.filter((c) => c.type === 'image').map((c) => Buffer.from(c.data!, 'base64').toString());

describe('saved signatures', () => {
  it('are listed with a picture of each, in order', async () => {
    const { h } = await open([entry(1), entry(2)]);
    const r = await h.callTool('ink_list_signatures', {});
    expect(parseToolResult(r as never)).toEqual({ signatures: [{ signature_id: 1 }, { signature_id: 2 }] });
    expect(shown(r)).toEqual(['https://photos.test/1.0.0.0.png', 'https://photos.test/2.0.0.0.png']);
    await h.close();
  });

  it('says when there are none', async () => {
    const { h } = await open(null);
    expect(parseToolResult((await h.callTool('ink_list_signatures', {})) as never)).toEqual({ signatures: [], note: expect.stringContaining('ink_save_signature') });
    await h.close();
  });

  it('uploads and saves one only after confirmation, and shows the file without downloading it', async () => {
    const { h, calls, downloads, wrote } = await open([]);
    expect(JSON.stringify(await confirmPreview(h, 'ink_save_signature', { path: 'sign.png' }))).toContain('Upload sign.png to Ink');
    expect(wrote()).toEqual([]);
    const r = await callConfirmed(h, 'ink_save_signature', { path: 'sign.png' });
    expect(parseToolResult(r as never)).toEqual({ saved: true, signature_id: 7 });
    expect(shown(r)).toEqual([readFileSync(join(dir, 'sign.png')).toString()]);
    expect(downloads).toEqual([]);
    expect(wrote()).toEqual(['upload', '/api/v1/signature/create']);
    expect(calls.find((c) => c.path.endsWith('/create'))!.body).toEqual({ photo_id: '70' });
    await h.close();
  });

  it('deletes one only after confirmation', async () => {
    const { h, calls, wrote } = await open([entry(1), entry(2)]);
    expect(JSON.stringify(await confirmPreview(h, 'ink_delete_signature', { signature_id: 1 }))).toContain('Delete saved signature 1');
    expect(wrote()).toEqual([]);
    expect(parseToolResult((await callConfirmed(h, 'ink_delete_signature', { signature_id: 1 })) as never)).toEqual({ deleted: true, signature_id: '1', left: 1 });
    expect(calls.find((c) => c.path.endsWith('/delete'))!.body).toEqual({ signature_id: '1' });
    await h.close();
  });

  it('does not claim a change that did not happen, and refuses an unknown id', async () => {
    const { h } = await open([entry(1)], true);
    expect(textOf((await callConfirmed(h, 'ink_save_signature', { path: 'sign.png' })) as never)).toMatch(/not in the saved ones/);
    expect(textOf((await callConfirmed(h, 'ink_delete_signature', { signature_id: 1 })) as never)).toMatch(/still saved/);
    expect(textOf((await h.callTool('ink_delete_signature', { signature_id: 9 })) as never)).toMatch(/no saved signature with id 9/);
    await h.close();
  });
});
