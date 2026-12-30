/**
 * What a chosen file really is, from its first bytes. Phones and old browsers
 * often leave the type empty or guess it from the name.
 * supabase/functions/menu-files/logic.ts repeats this check and has the last word.
 */
export type MenuExt = 'jpg' | 'png' | 'webp' | 'heic' | 'pdf';

const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);

export function detectMenuFile(head: Uint8Array): MenuExt | null {
  const text = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (head[0] === 0x89 && text(1, 8) === 'PNG\r\n\x1a\n') return 'png';
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  if (text(4, 8) === 'ftyp' && HEIC_BRANDS.has(text(8, 12))) return 'heic';
  if (text(0, 5) === '%PDF-') return 'pdf';
  return null;
}

export const MENU_TYPE: Record<MenuExt, string> = {
  jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', pdf: 'application/pdf',
};
