import { type Picture, type Quad, between, cut } from './picture';
import type { Runtime, Session } from './reader';

/**
 * The price reader: a small model of our own (docs/menu-reading.md) that knows
 * only numbers, because the general one takes ٥ for an O and loses the dot that
 * is an Arabic zero. Its answers: 1 to 10 are 0-9, 11 to 20 are ٠-٩, 21 is a
 * decimal mark, 22 is any other ink, such as a currency or a dotted line.
 */
export interface NumberRead {
  /** Whole pounds, or null when this is not one number between 1 and 99999. */
  value: number | null;
  /** Something stands where piasters would, and it is not zero. */
  piasters: boolean;
  /** How sure the least sure digit is, 0 to 1. */
  sure: number;
  arabic: boolean;
  /** No ink the model knows. */
  empty: boolean;
}

/** The same ink read as either kind of numeral. */
export interface NumberGuess {
  arabic: NumberRead;
  western: NumberRead;
  /** Above zero when it looks more like ٠-٩. */
  lean: number;
  /** How far the ink stands out, in levels of gray. */
  contrast: number;
}

export const NO_NUMBER: NumberRead = { value: null, piasters: false, sure: 0, arabic: false, empty: false };
const HEIGHT = 32, WIDTH = 192, CLASSES = 23;

/** Dark or light print, any color: ink becomes negative, paper zero. */
function even(planes: Float32Array): Float32Array {
  const size = HEIGHT * WIDTH;
  const out = new Float32Array(size);
  for (let i = 0; i < size; i++) out[i] = (planes[i] * 0.114 + planes[size + i] * 0.587 + planes[2 * size + i] * 0.299) * 127.5 + 127.5;
  return out;
}

export function parseClasses(classes: readonly number[], sure: number, arabic: boolean): NumberRead {
  // One run of digits, perhaps with piasters; other ink may stand on either side.
  const runs: number[][] = [[]];
  let mark = -1;
  for (const c of classes) {
    if (c === 22) { if (runs[runs.length - 1].length) runs.push([]); continue; }
    if (c === 21) { if (runs[runs.length - 1].length && mark < 0) mark = runs[runs.length - 1].length; continue; }
    runs[runs.length - 1].push((c - 1) % 10);
  }
  const filled = runs.filter(run => run.length);
  if (filled.length !== 1) return { ...NO_NUMBER, sure, arabic, empty: !classes.length };
  let digits = filled[0], piasters = false;
  if (mark > 0 && digits.length - mark <= 2 && digits.length > mark) {
    piasters = digits.slice(mark).some(d => d > 0);
    digits = digits.slice(0, mark);
  }
  if (digits.length > 5 || digits[0] === 0) return { ...NO_NUMBER, sure, arabic };
  return { value: Number(digits.join('')), piasters, sure, arabic, empty: false };
}

export class NumberReader {
  constructor(private readonly runtime: Runtime, private readonly session: Session) {}

  async read(picture: Picture, quad: Quad): Promise<NumberGuess> {
    const width = Math.max(8, Math.min(WIDTH, Math.round((HEIGHT * between(quad[0], quad[1])) / Math.max(1, between(quad[0], quad[3])))));
    const planes = new Float32Array(3 * WIDTH * HEIGHT);
    cut(picture, quad, width, HEIGHT, planes, WIDTH);
    const gray = even(planes);
    const seen: number[] = [];
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < width; x++) seen.push(gray[y * WIDTH + x]);
    seen.sort((a, b) => a - b);
    const at = (part: number) => seen[Math.min(seen.length - 1, Math.round(part * (seen.length - 1)))];
    const paper = at(0.5), dark = paper - at(0.02), light = at(0.98) - paper;
    const span = Math.max(dark, light, 8), sign = light > dark ? -1 : 1;
    const input = new Float32Array(WIDTH * HEIGHT);
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < width; x++) {
      input[y * WIDTH + x] = Math.max(-1.5, Math.min(1.5, (sign * (gray[y * WIDTH + x] - paper)) / span));
    }
    const out = (await this.session.run({ [this.session.inputNames[0]]: new this.runtime.Tensor('float32', input, [1, 1, HEIGHT, WIDTH]) }))[this.session.outputNames[0]];
    const scores = out.data as Float32Array, steps = out.dims[1];
    const pick = (skipFrom: number, skipTo: number, arabic: boolean): NumberRead & { fit: number } => {
      const classes: number[] = [];
      let last = 0, sure = 1, fit = 0;
      for (let t = 0; t < steps; t++) {
        let best = 0, top = -Infinity;
        for (let c = 0; c < CLASSES; c++) {
          if (c >= skipFrom && c <= skipTo) continue;
          const p = scores[t * CLASSES + c];
          if (p > top) { top = p; best = c; }
        }
        fit += Math.log(Math.max(1e-6, top));
        if (best !== 22) sure = Math.min(sure, top);
        if (best && best !== last) classes.push(best);
        last = best;
      }
      return { ...parseClasses(classes, sure, arabic), fit };
    };
    const arabic = pick(1, 10, true), western = pick(11, 20, false);
    return { arabic, western, lean: arabic.fit - western.fit, contrast: Math.max(dark, light) };
  }
}
