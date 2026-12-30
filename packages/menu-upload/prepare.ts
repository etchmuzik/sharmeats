import { type MenuExt, MENU_TYPE, detectMenuFile } from './detect';

export const MAX_MENU_FILES = 20;
export const MAX_MENU_BYTES = 20 * 1024 * 1024;

export type MenuProblem = 'type' | 'size' | 'unreadable' | 'full' | 'used' | 'refused' | 'connection';
/** Something the person can act on. Anything else is a connection problem and is tried again. */
export class MenuFileError extends Error {
  constructor(readonly problem: MenuProblem) { super(problem); }
}

/** Photos past this are redrawn before sending: it saves most of the wait on a slow line. */
const REDRAW_ABOVE = 1.5 * 1024 * 1024;
/** Long edge of a redrawn photo. Small print on a two-page menu stays readable. */
const LONG_EDGE = 3000;

export interface PreparedFile { blob: Blob; ext: MenuExt; type: string; stem: string }

/** A smaller JPEG, or null when this browser can't open the picture. */
async function redraw(file: Blob): Promise<Blob | null> {
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); } catch { return null; }
  try {
    const scale = Math.min(1, LONG_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const pen = canvas.getContext('2d');
    if (!pen) return null;
    pen.fillStyle = '#fff'; // A transparent screenshot would turn black as a JPEG.
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.85));
  } finally {
    bitmap.close();
  }
}

/** Named after its content, so the same photo sent twice is one file. */
async function stemOf(content: ArrayBuffer): Promise<string> {
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', content))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
}

export async function prepareMenuFile(file: File): Promise<PreparedFile> {
  // A photo over 60 MB is not a photo of a menu, and reading it could crash a small phone.
  if (file.size > 3 * MAX_MENU_BYTES) throw new MenuFileError('size');
  let content: ArrayBuffer;
  // A photo that still lives in the cloud can't be read without a connection.
  try { content = await file.arrayBuffer(); } catch { throw new MenuFileError('unreadable'); }
  const ext = detectMenuFile(new Uint8Array(content, 0, Math.min(16, content.byteLength)));
  if (!ext) throw new MenuFileError('type');
  const stem = await stemOf(content);
  if (ext !== 'pdf' && (ext === 'heic' || file.size > REDRAW_ABOVE)) {
    const smaller = await redraw(file);
    if (smaller && (ext === 'heic' || smaller.size < file.size)) {
      if (smaller.size > MAX_MENU_BYTES) throw new MenuFileError('size');
      return { blob: smaller, ext: 'jpg', type: MENU_TYPE.jpg, stem };
    }
  }
  if (file.size > MAX_MENU_BYTES) throw new MenuFileError('size');
  return { blob: file, ext, type: MENU_TYPE[ext], stem };
}
