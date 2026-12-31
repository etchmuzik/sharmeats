import { type Look, type ReadSection, SIZE, type Seen, arrange } from './arrange';
import { westernDigits } from './letters';
import type { NumberGuess, NumberRead, NumberReader } from './numbers';
import { type Picture, type Quad, between, grow, rowsOf } from './picture';
import type { Line, Reader } from './reader';

/** Below this, a price is shown to the owner as "check this". */
export const PRICE_SURE = 0.9;
/** Below this, there is no price here worth showing. */
const PRICE_SEEN = 0.35;

/** Letters the general model writes when it looks at a number. */
const LOOKS_LIKE_DIGITS = /[oOIlVvEεTrqgSsZbBAΛعهTtiD|]/g;
const CURRENCY = /EGP|L\.?\s?E\.?|£|ج\s?\.?\s?م|جنيه|ج/gi;
const wordy = (text: string) => (text.replace(CURRENCY, '').replace(LOOKS_LIKE_DIGITS, '').match(/\p{L}/gu) ?? []).length > 1;

/** A menu is printed in one kind of numeral. When one price could be either, the page decides. */
export function choose(guess: NumberGuess, pageLean: number): NumberRead {
  const arabic = Math.abs(guess.lean) < 10 && pageLean ? pageLean > 0 : guess.lean > 0;
  return arabic ? guess.arabic : guess.western;
}

export async function readPage(picture: Picture, reader: Reader, numbers: NumberReader, onProgress?: (part: number) => void): Promise<ReadSection[]> {
  const lines = await reader.lines(picture, (done, of) => onProgress?.((0.9 * done) / of));
  return arrangeLines(picture, lines, numbers);
}

/**
 * The line finder cuts close: it can leave out the thin first digit or the dot
 * that is an Arabic zero. So a price is read from the box and from two wider
 * ones, and only counts as sure when they agree.
 */
const CROPS: readonly (readonly [number, number])[] = [[0.25, 0.1], [0, 0], [0.5, 0.15]];
interface PriceRead { value: number | null; sure: boolean; agree: boolean; contrast: number; empty: boolean }

function vote(guesses: readonly NumberGuess[], pageLean: number): PriceRead {
  const votes = new Map<number, number>();
  let best = 0, count = 0, arabic = false, piasters = false, empty = true;
  for (const guess of guesses) {
    const number = choose(guess, pageLean);
    if (!number.empty) empty = false;
    if (number.value === null || number.sure < PRICE_SEEN) continue;
    votes.set(number.value, (votes.get(number.value) ?? 0) + number.sure);
    best = Math.max(best, number.sure);
    count++;
    arabic = number.arabic;
    piasters ||= number.piasters;
  }
  const value = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  // Prices here end in 0 or 5. An Arabic one that does not has often lost its zero.
  const whole = !arabic || value === null || value % 5 === 0;
  const agree = votes.size === 1 && count > 1 && whole && !piasters;
  return { value, agree, sure: agree && best >= PRICE_SURE, contrast: Math.max(...guesses.map(g => g.contrast)), empty };
}

/** Prices close under each other are sometimes found as one tall box. */
function apart(picture: Picture, lines: readonly Line[]): Line[] {
  const heights = lines.filter(line => wordy(line.text)).map(line => between(line.quad[0], line.quad[3])).sort((a, b) => a - b);
  const usual = heights[heights.length >> 1];
  return lines.flatMap(line => {
    const wide = between(line.quad[0], line.quad[1]), high = between(line.quad[0], line.quad[3]);
    if (!usual || wordy(line.text) || high < 1.5 * usual || wide > 1.3 * high) return [line];
    const rows = rowsOf(picture, line.quad, usual);
    return rows.length > 1 ? rows.map(quad => ({ ...line, quad, text: '', sure: 0, digits: '', digitsSure: 0 })) : [line];
  });
}

export async function arrangeLines(picture: Picture, found: readonly Line[], numbers: NumberReader): Promise<ReadSection[]> {
  const lines = apart(picture, found);
  const guesses = new Map<Line, NumberGuess[]>();
  for (const line of lines) {
    if (wordy(line.text) || between(line.quad[0], line.quad[1]) > 7 * between(line.quad[0], line.quad[3])) continue;
    const list: NumberGuess[] = [];
    for (const [x, y] of CROPS) list.push(await numbers.read(picture, grow(line.quad, x, y)));
    guesses.set(line, list);
  }
  let pageLean = 0;
  const inks: number[] = [];
  for (const [g] of guesses.values()) {
    if ((g.arabic.value ?? g.western.value) === null) continue;
    pageLean += Math.max(-20, Math.min(20, g.lean));
    inks.push(g.contrast);
  }
  const ink = inks.sort((a, b) => a - b)[inks.length >> 1] ?? 0;

  const seen: Seen[] = lines.map(line => {
    const guess = guesses.get(line);
    const read = guess && vote(guess, pageLean);
    const base = { text: line.text, sure: line.sure, quad: line.quad };
    // S, M and L above the prices. On a page with Arabic numerals an S can be a badly read number.
    if (pageLean <= 0 && SIZE.test(line.text.trim())) return base;
    if (!read || read.value === null) {
      // A number nobody could read still says that a dish has a price here.
      const lost = read && !SIZE.test(line.text.trim()) && (line.sure < 0.9 || /\d/.test(westernDigits(line.text))) && !read.empty;
      return lost ? { ...base, price: { value: null, sure: false } } : base;
    }
    // The general model reads Western numerals well. When it differs, a person looks.
    const other = pageLean <= 0 && line.digitsSure > 0.9 && line.text.replace(CURRENCY, '').trim() === line.digits ? Number(line.digits) : null;
    if (other !== null && other !== read.value) return { ...base, price: { value: other, sure: false } };
    // Two different readers that agree need less.
    const both = other !== null && read.agree;
    return { ...base, price: { value: read.value, sure: read.sure || both } };
  });
  const look: Look = async (quad: Quad) => {
    const list: NumberGuess[] = [];
    for (const [x, y] of CROPS) list.push(await numbers.read(picture, grow(quad, x - 0.25, y)));
    const read = vote(list, pageLean);
    if (read.value !== null) return { value: read.value };
    return read.contrast < 0.4 * ink ? 'paper' : 'ink';
  };
  return arrange(seen, look);
}
