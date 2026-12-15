// The photo a card tool is given: a file in the upload folder on a local
// install, or an upload slot's blobKey on a hosted one. mcp-utils vets both
// (folder, file type, real image bytes, size) and refuses a path when hosted.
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
