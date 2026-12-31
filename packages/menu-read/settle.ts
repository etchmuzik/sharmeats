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

// Letters that differ only in their dots, or in a hamza.
const SHAPES = ['بتثنيى', 'اأإآ', 'جحخ', 'دذ', 'رز', 'سش', 'صض', 'طظ', 'عغ', 'فق', 'هة'];
const shape = (letter: string) => { const i = SHAPES.findIndex(s => s.includes(letter)); return i < 0 ? letter : String(i); };
const flat = (text: string) => text.replace(/ى/g, 'ي').replace(/[أإآ]/g, 'ا');
const bare = (text: string) => [...text].map(shape).join('');

/** The same line as the PDF spells it and as its picture reads. */
export interface Pair { pdf: string; picture: string }

/**
 * Some fonts draw the dots apart from the letters, and then the PDF names the
 * wrong ones ("فطايف" for "قطايف"). One such line can be a slip of the picture;
 * a third of the page cannot.
 */
export function dotsAstray(pairs: readonly Pair[]): boolean {
  const same = pairs.map(p => ({ a: plain(p.pdf), b: plain(p.picture) })).filter(p => isArabic(p.a) && bare(p.a) === bare(p.b));
  return same.length > 4 && same.filter(p => flat(p.a) !== flat(p.b)).length > same.length / 3;
}

/**
 * Many programs write Arabic into a PDF with joined letters back to front
 * ("محيش" for "محشي"). The letters are right and their order is not, so the
 * picture of the same words says which neighbours to swap. No letter is changed,
 * unless the page's dots are astray.
 */
export function settle(fromPdf: string, fromPicture: string, dots = false): { text: string; sure: boolean } {
  if (!isArabic(fromPdf)) return { text: fromPdf, sure: true };
  const guide = plain(fromPicture);
  const apart = dots ? (a: string, b: string) => distance(bare(a), bare(b)) : distance;
  let text = plain(fromPdf), far = apart(text, guide);
  for (let better = true; better && far;) {
    better = false;
    for (let i = 0; i < text.length - 1 && far; i++) {
      const tries = [text.slice(0, i) + text[i + 1] + text[i] + text.slice(i + 2)];
      if (i < text.length - 2) tries.push(text.slice(0, i) + text[i + 2] + text[i + 1] + text[i] + text.slice(i + 3));
      if (text[i] === ' ') tries.push(text.slice(0, i) + text.slice(i + 1));
      for (const next of tries) {
        const now = apart(next, guide);
        if (now < far) { text = next; far = now; better = true; break; }
      }
    }
  }
  // Some files carry no spaces at all. The letters stay the PDF's, the picture says where the words end.
  if (!/ /.test(text) && / /.test(guide) && apart(text, guide.replace(/ /g, '')) === 0) {
    const letters = [...text];
    text = [...guide].map(letter => (letter === ' ' ? ' ' : letters.shift())).join('');
    far = apart(text, guide);
  }
  if (dots) {
    // Same letters under the dots: the picture shows which dots they carry.
    // A last yeh and a hamza stay as the PDF has them, because pictures lose those.
    if (far) return { text, sure: false };
    return { text: [...guide].map((letter, i) => (/[ىاأإآ]/.test(letter) && !/[بتثن]/.test(text[i]) ? text[i] : letter)).join(''), sure: true };
  }
  return { text, sure: far <= Math.max(0, Math.floor(text.length / 8)) };
}
