/** What the reading model can write, and turning its answer into text. */
const ARABIC = /[\u0590-\u08ff\ufb50-\ufdff\ufe70-\ufeff]/;
export const isArabic = (text: string) => ARABIC.test(text);

export interface Letters { text: string; sure: number }

export const digitValue = (letter: string): number => {
  const code = letter.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 0x660 && code <= 0x669) return code - 0x660;
  if (code >= 0x6f0 && code <= 0x6f9) return code - 0x6f0;
  return -1;
};
export const westernDigits = (text: string) => [...text].map(c => { const d = digitValue(c); return d < 0 ? c : String(d); }).join('');

/** The model reads the picture left to right; Arabic is written back in reading order, numbers and Latin words kept whole. */
export function readingOrder(text: string): string {
  if (!isArabic(text.replace(/[٠-٩۰-۹]/g, ''))) return text;
  return (text.match(/[a-zA-Z0-9٠-٩۰-۹]+(?:[ .:,/*+%-]+[a-zA-Z0-9٠-٩۰-۹]+)*|[\s\S]/g) ?? []).reverse().join('')
    .replace(/[()[\]{}]/g, c => ({ '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{' })[c]!);
}

/** Best letter at each step, repeats and blanks taken out. `only` limits which letters may win. */
export function decode(scores: Float32Array, steps: number, classes: number, dictionary: readonly string[], only?: readonly number[]): { raw: string; sure: number } {
  let raw = '';
  let sure = 1;
  let last = 0;
  for (let t = 0; t < steps; t++) {
    const row = t * classes;
    let best = 0, top = scores[row];
    if (only) { for (const c of only) if (scores[row + c] > top) { top = scores[row + c]; best = c; } }
    else for (let c = 1; c < classes; c++) if (scores[row + c] > top) { top = scores[row + c]; best = c; }
    if (best && best !== last) { raw += dictionary[best] ?? ''; sure = Math.min(sure, top); }
    last = best;
  }
  return { raw, sure: raw ? sure : 0 };
}
