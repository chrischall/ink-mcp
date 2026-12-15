// The photo a card tool is given: a file in the upload folder on a local
// install, or an upload slot's blobKey on a hosted one. mcp-utils vets both
// (folder, file type, real image bytes, size) and refuses a path when hosted.
import { McpToolError } from '@chrischall/mcp-utils';
import { resolveUploadSource, type UploadSource } from '@chrischall/mcp-utils/export';
import { z } from 'zod';
import { getUploadDir } from './config.js';

export const UPLOAD_SLOT_TOOL = 'ink_upload_slots';
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
export const PHOTO_MIME_TYPES = ['image/jpeg', 'image/png'];

/** The tool arguments that name a photo. */
export const photoFields = {
  path: z.string().optional().describe('Local install: a JPEG or PNG in the upload folder (INK_UPLOAD_DIR, default ~/Downloads/ink-mcp).'),
  blobKey: z.string().optional().describe(`Hosted connector: the blobKey from ${UPLOAD_SLOT_TOOL}, after the photo was PUT to it.`),
};

/** What a confirmation says about a file. */
export const describeFile = (f: UploadSource) => ({ file: f.fileName, size_bytes: f.sizeBytes, sha256: f.sha256 });

export interface PhotoRef {
  path?: string;
  blobKey?: string;
}

/** Read and vet one photo. Reading never deletes an upload; call `release()` once it is used. */
export function readPhoto(ref: PhotoRef, allowedMimeTypes = PHOTO_MIME_TYPES): Promise<UploadSource> {
  const dir = getUploadDir();
  return resolveUploadSource(ref, {
    maxBytes: MAX_PHOTO_BYTES,
    allowedMimeTypes,
    path: {
      mimeByExt: { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' },
      allowedRoots: [dir],
      baseDir: dir,
      denyHiddenSegments: true,
    },
    names: { path: 'path', blobKey: 'blobKey', slotTool: UPLOAD_SLOT_TOOL },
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
