/**
 * Turns a quick typed or pasted menu into sections and priced dishes.
 *
 *   Sandwiches:            <- a line ending in ":" (or starting with "#") starts a section
 *   Foul sandwich - 15     <- a dish: name, then a whole price in EGP at the end
 *   طعمية ٢٠                <- Arabic digits work too
 *
 * Lines without a price are reported back, never guessed.
 */
export interface QuickDish { name: string; price: number }
export interface QuickSection { name: string; dishes: QuickDish[] }
export interface QuickMenu { sections: QuickSection[]; skipped: { line: number; text: string }[] }

export const DEFAULT_SECTION = 'Menu';
const MAX_PRICE = 20000;

function westernDigits(s: string): string {
  return s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) % 16));
}

export function parseQuickMenu(text: string): QuickMenu {
  const sections: QuickSection[] = [];
  const skipped: QuickMenu['skipped'] = [];
  let current: QuickSection | null = null;
  const section = (name: string) => {
    const found = sections.find((s) => s.name.toLowerCase() === name.toLowerCase());
    current = found ?? { name, dishes: [] };
    if (!found) sections.push(current);
    return current;
  };

  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const heading = line.match(/^#+\s*(.+)$/) ?? line.match(/^(.+?)\s*[:：]$/);
    if (heading) {
      const name = heading[1].trim().slice(0, 80);
      if (name) section(name);
      return;
    }
    const m = westernDigits(line).match(/^(.*?)[\s\-–—:|.,=]*(?:EGP|LE|ج\.?م|جنيه)?\s*(\d{1,5})(?:[.,]0{1,2})?\s*(?:EGP|LE|ج\.?م|جنيه)?$/i);
    const name = m?.[1].replace(/[\s\-–—:|.,=]+$/, '').trim() ?? '';
    const price = m ? Number(m[2]) : NaN;
    if (!m || name.length < 2 || name.length > 120 || !(price > 0) || price > MAX_PRICE) {
      skipped.push({ line: i + 1, text: line });
      return;
    }
    (current ?? section(DEFAULT_SECTION)).dishes.push({ name, price });
  });

  return { sections: sections.filter((s) => s.dishes.length > 0), skipped };
}

export function dishCount(menu: QuickMenu): number {
  return menu.sections.reduce((n, s) => n + s.dishes.length, 0);
}
