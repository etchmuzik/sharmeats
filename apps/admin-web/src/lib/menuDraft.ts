import type { FoundDish, FoundSection } from '@sharmeats/menu-read';
import type { QuickMenu } from './quickMenu';

/** One row for import_merchant_menu. */
export interface DishRow {
  section_name: string; item_name: string; description: string; price_egp: number; image: string; flags: string[]; is_available: boolean;
}

const MAX_PRICE = 10_000; // What import_merchant_menu accepts.
const MAX_ROWS = 500;

/**
 * Turns checked lines into rows, or says what stops them. The import refuses the
 * whole menu over one bad row, so the person hears about it here first.
 */
export function dishRows(menu: QuickMenu): { rows: DishRow[]; problems: string[] } {
  const rows: DishRow[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const section of menu.sections) {
    for (const dish of section.dishes) {
      const key = `${section.name}\n${dish.name}`.toLowerCase();
      if (seen.has(key)) problems.push(`“${dish.name}” is in “${section.name}” twice.`);
      else if (dish.price > MAX_PRICE) problems.push(`“${dish.name}” costs ${dish.price} EGP. The most a dish can cost is ${MAX_PRICE}.`);
      seen.add(key);
      rows.push({ section_name: section.name, item_name: dish.name, description: '', price_egp: dish.price, image: '', flags: [], is_available: true });
    }
  }
  if (rows.length > MAX_ROWS) problems.push(`${rows.length} dishes is too many at once. Save up to ${MAX_ROWS} at a time.`);
  return { rows, problems };
}

export interface AdminMenuFile {
  id: string;
  /** null while the sender has not applied yet. */
  restaurant_id: string | null;
  restaurant_name: string | null;
  visible: boolean;
  stage: string;
  sender: string | null;
  file_name: string;
  kind: 'photo' | 'pdf';
  storage_path: string;
  bytes: number;
  created_at: string;
  used_at: string | null;
}

export interface MenuGroup { key: string; restaurantId: string | null; name: string; stage: string; visible: boolean; files: AdminMenuFile[]; waiting: number; since: string }

const STAGE: Record<string, string> = {
  not_applied: 'Still signing up', claim: 'Claim waiting', submitted: 'Applied', rejected: 'Turned down', approved: 'Approved', live: 'Approved', draft: 'Listed',
};
export const stageLabel = (stage: string) => STAGE[stage] ?? stage;

/** One entry per restaurant, those with files nobody has worked on first, oldest first. */
export function groupMenuFiles(files: readonly AdminMenuFile[]): MenuGroup[] {
  const groups = new Map<string, MenuGroup>();
  for (const file of files) {
    const key = file.restaurant_id ?? `sender:${file.sender}`;
    const group = groups.get(key) ?? {
      key, restaurantId: file.restaurant_id, name: file.restaurant_name ?? 'Someone still signing up', stage: file.stage, visible: file.visible,
      files: [], waiting: 0, since: file.created_at,
    };
    group.files.push(file);
    if (!file.used_at) group.waiting += 1;
    if (file.created_at < group.since) group.since = file.created_at;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => Number(b.waiting > 0) - Number(a.waiting > 0) || a.since.localeCompare(b.since));
}

/** What a file gave, as lines for the draft box. A size becomes part of the name; an unsure price is left for a person. */
export function readingLines(sections: readonly FoundSection[]): { lines: string; unsure: FoundDish[] } {
  const lines: string[] = [];
  const unsure: FoundDish[] = [];
  for (const section of sections) {
    if (section.name) lines.push(`${section.name.replace(/[:：\s]+$/, '')}:`);
    for (const dish of section.dishes) {
      if (!dish.nameSure || dish.prices.some(price => !price.sure || price.value === null)) unsure.push(dish);
      for (const price of dish.prices) {
        lines.push(`${dish.name}${price.label ? ` (${price.label})` : ''} ${price.sure && price.value !== null ? price.value : '?'}`);
      }
    }
  }
  return { lines: lines.some(line => !line.endsWith(':')) ? lines.join('\n') : '', unsure };
}
