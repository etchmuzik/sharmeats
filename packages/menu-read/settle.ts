import { isArabic } from './letters';

const plain = (text: string) => text.replace(/[\u064b-\u0652\u0640]/g, '');
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let corner = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j];
      row[j] = Math.min(up + 1, row[j - 1] + 1, corner + (a[i - 1] === b[j - 1] ? 0 : 1));
      corner = up;
    }
  }
  return row[b.length];
}

/**
 * Many programs write Arabic into a PDF with joined letters back to front
 * ("محيش" for "محشي"). The letters are right and their order is not, so the
 * picture of the same words says which neighbours to swap. No letter is changed.
 */
export function settle(fromPdf: string, fromPicture: string): { text: string; sure: boolean } {
  if (!isArabic(fromPdf)) return { text: fromPdf, sure: true };
  const guide = plain(fromPicture);
  let text = plain(fromPdf), far = distance(text, guide);
  for (let better = true; better && far;) {
    better = false;
    for (let i = 0; i < text.length - 1 && far; i++) {
      const tries = [text.slice(0, i) + text[i + 1] + text[i] + text.slice(i + 2)];
      if (i < text.length - 2) tries.push(text.slice(0, i) + text[i + 2] + text[i + 1] + text[i] + text.slice(i + 3));
      if (text[i] === ' ') tries.push(text.slice(0, i) + text.slice(i + 1));
      for (const next of tries) {
        const now = distance(next, guide);
        if (now < far) { text = next; far = now; better = true; break; }
      }
    }
  }
  return { text, sure: far <= Math.max(0, Math.floor(text.length / 8)) };
}
