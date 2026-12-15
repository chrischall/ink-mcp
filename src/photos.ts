// The photo a card tool is given: a file in the upload folder on a local
// install, or an upload slot's blobKey on a hosted one. mcp-utils vets both
// (folder, file type, real image bytes, size) and refuses a path when hosted.
import { resolveUploadSource, type UploadSource } from '@chrischall/mcp-utils/export';
import { getUploadDir } from './config.js';

export const UPLOAD_SLOT_TOOL = 'ink_upload_slots';
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
export const PHOTO_MIME_TYPES = ['image/jpeg', 'image/png'];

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
