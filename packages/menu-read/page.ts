import { type Look, type ReadSection, SIZE, type Seen, arrange } from './arrange';
import { westernDigits } from './letters';
import type { NumberGuess, NumberRead, NumberReader } from './numbers';
import { type Picture, type Quad, between } from './picture';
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

export async function arrangeLines(picture: Picture, lines: readonly Line[], numbers: NumberReader): Promise<ReadSection[]> {
  const guesses = new Map<Line, NumberGuess>();
  for (const line of lines) {
    if (wordy(line.text) || between(line.quad[0], line.quad[1]) > 7 * between(line.quad[0], line.quad[3])) continue;
    guesses.set(line, await numbers.read(picture, line.quad));
  }
  let pageLean = 0;
  const inks: number[] = [];
  for (const g of guesses.values()) {
    if ((g.arabic.value ?? g.western.value) === null) continue;
    pageLean += Math.max(-20, Math.min(20, g.lean));
    inks.push(g.contrast);
  }
  const ink = inks.sort((a, b) => a - b)[inks.length >> 1] ?? 0;

  const seen: Seen[] = lines.map(line => {
    const guess = guesses.get(line);
    const number = guess && choose(guess, pageLean);
    if (!number || number.value === null || number.sure < PRICE_SEEN) {
      // A number nobody could read still says that a dish has a price here.
      const lost = guess && !SIZE.test(line.text.trim()) && (line.sure < 0.9 || /\d/.test(westernDigits(line.text))) && !guess[number!.arabic ? 'arabic' : 'western'].empty;
      return { text: line.text, sure: line.sure, quad: line.quad, ...(lost ? { price: { value: null, sure: false } } : {}) };
    }
    // Two readers that agree count for more than one. When they differ, a person looks.
    const other = !number.arabic && line.digitsSure > 0.9 && line.text.replace(CURRENCY, '').trim() === line.digits ? Number(line.digits) : null;
    const agrees = line.digits === String(number.value) && line.digitsSure > 0.5;
    const value = other !== null && other !== number.value ? (line.digitsSure > number.sure ? other : number.value) : number.value;
    return { text: line.text, sure: line.sure, quad: line.quad, price: { value, sure: !number.piasters && (other === null || other === number.value) && number.sure >= (agrees ? 0.7 : PRICE_SURE) } };
  });
  const look: Look = async (quad: Quad) => {
    const guess = await numbers.read(picture, quad);
    const number = choose(guess, pageLean);
    if (number.value !== null && number.sure > 0.6) return { value: number.value };
    return guess.contrast < 0.4 * ink ? 'paper' : 'ink';
  };
  return arrange(seen, look);
}
