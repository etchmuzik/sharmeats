import { type ReadSection, type Seen, arrange, priceOnly } from './arrange';
import { isArabic, westernDigits } from './letters';
import type { Quad } from './picture';
import { type Pair, dotsAstray, settle } from './settle';

/** One run of text as PDF.js gives it. */
export interface PdfRun { str: string; transform: readonly number[]; width: number; height: number }

/** Text that came out of a broken font: symbols and boxes where words should be. */
const readable = (text: string) => {
  const ink = text.replace(/\s/g, '');
  const good = ink.match(/[\p{Script=Latin}\p{Script=Arabic}\p{N}.,:;()&'’"/+*%-]/gu) ?? [];
  return ink.length > 0 && good.length / ink.length > 0.9;
};

/** Puts the runs of one printed line back together. */
export function pdfLines(runs: readonly PdfRun[], toPage: (x: number, y: number) => [number, number]): Seen[] {
  const parts = runs.filter(run => run.str.trim()).map(run => {
    const size = Math.hypot(run.transform[2], run.transform[3]) || run.height;
    const [x, y] = [run.transform[4], run.transform[5]];
    const [left, bottom] = toPage(x, y - 0.22 * size), [right, top] = toPage(x + run.width, y + 0.78 * size);
    return { text: run.str.normalize('NFKC').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ''), left: Math.min(left, right), right: Math.max(left, right), top: Math.min(top, bottom), bottom: Math.max(top, bottom) };
  }).filter(part => part.text.trim() && part.right > part.left && part.bottom > part.top);
  parts.sort((a, b) => a.left - b.left);
  const lines: (typeof parts)[] = [];
  for (const part of parts) {
    const high = part.bottom - part.top;
    const home = lines.find(line => {
      const last = line[line.length - 1], h = last.bottom - last.top;
      return Math.abs((last.top + last.bottom) / 2 - (part.top + part.bottom) / 2) < 0.35 * Math.min(h, high)
        && Math.max(h, high) < 1.4 * Math.min(h, high) && part.left - last.right < 0.6 * Math.min(h, high);
    });
    if (home) home.push(part); else lines.push([part]);
  }
  return lines.map(line => {
    const arabic = isArabic(line.map(p => p.text).join('').replace(/[٠-٩۰-۹]/g, ''));
    const run = arabic ? [...line].reverse() : line;
    let text = '';
    run.forEach((part, i) => {
      const before = run[i - 1];
      const gap = before ? Math.max(part.left - before.right, before.left - part.right) : 0;
      text += (before && gap > 0.16 * (part.bottom - part.top) && !/\s$/.test(text) ? ' ' : '') + part.text;
    });
    const left = Math.min(...line.map(p => p.left)), right = Math.max(...line.map(p => p.right));
    const top = Math.min(...line.map(p => p.top)), bottom = Math.max(...line.map(p => p.bottom));
    const quad: Quad = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
    text = text.replace(/\s+/g, ' ').trim();
    const price = priceOnly(text);
    return { text, sure: 1, quad, ...(price ? { price } : {}) };
  });
}

/** What the picture says at each place, for lines whose letters may be out of order. */
export type ReadLines = (quads: Quad[]) => Promise<string[]>;

const isWords = (line: Seen) => !line.price && isArabic(line.text.replace(/[٠-٩۰-۹]/g, ''));
/** Room for the first and last letter, which reach over their box. */
const roomy = ([tl, tr, br, bl]: Quad): Quad => {
  const more = 0.15 * (bl.y - tl.y);
  return [{ x: tl.x - more, y: tl.y }, { x: tr.x + more, y: tr.y }, { x: br.x + more, y: br.y }, { x: bl.x - more, y: bl.y }];
};

/** True when the page has enough real text to be worth arranging. */
export function pdfHasText(lines: readonly Seen[]): boolean {
  return readable(lines.map(line => line.text).join('')) && lines.filter(line => line.price || /\d/.test(westernDigits(line.text))).length > 0;
}

/**
 * Dishes from a page that holds real text, or null when the page has to be read as a picture.
 * `known` gathers what earlier pages of the same file said, because a short page can't show that its dots are astray.
 */
export async function arrangePdfPage(lines: readonly Seen[], readLines?: ReadLines, known: Pair[] = []): Promise<ReadSection[] | null> {
  const words = lines.filter(isWords);
  const pictured = words.length && readLines ? await readLines(words.map(line => roomy(line.quad))) : null;
  if (pictured) known.push(...words.map((line, i) => ({ pdf: line.text, picture: pictured[i] })));
  const dots = dotsAstray(known);
  const seen: Seen[] = lines.map(line => {
    if (!isWords(line)) return line;
    const { text, sure } = pictured ? settle(line.text, pictured[words.indexOf(line)], dots) : { text: line.text, sure: false };
    return { ...line, text, sure: sure ? 1 : 0 };
  });
  const sections = await arrange(seen);
  const dishes = sections.flatMap(section => section.dishes);
  const priced = dishes.filter(dish => dish.prices.every(price => price.value !== null)).length;
  return priced > 0 && priced >= 0.6 * dishes.length ? sections : null;
}
