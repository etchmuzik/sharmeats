import type { FoundSection } from '@sharmeats/menu-read';

/** The list an owner goes over: read from their files, not yet a menu. */
export interface DraftPrice { label: string; value: string; check: boolean }
export interface DraftDish { id: string; name: string; description: string; checkName: boolean; prices: DraftPrice[] }
export interface DraftSection { id: string; name: string; dishes: DraftDish[] }
export interface MenuDraft {
  request: string;
  files: string[];
  sections: DraftSection[];
  /** Present from the moment we send until we know the outcome. Keep the original language on retry. */
  pending?: { section: string; size: string };
}

export const MAX_DISHES = 500;
const MAX_PRICE = 10_000; // What import_merchant_menu accepts.
const MAX_STEP = 2_000; // The most one size may add to a price.
const key = (restaurantId: string) => `sharmeats.menu-reading.${restaurantId}`;
const busyKey = (restaurantId: string) => `${key(restaurantId)}.busy`;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const clean = (text: string, most: number) => text.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);

/** Adds what one file gave to the list. Pictures are kept apart: they are too big to store. */
export function addFound(draft: MenuDraft | null, fileId: string, found: readonly FoundSection[], newId: () => string = () => crypto.randomUUID()): { draft: MenuDraft; pictures: Record<string, string> } {
  const pictures: Record<string, string> = {};
  // A file that gave nothing stays with the team: only files behind a dish count as done.
  const files = [...(draft?.files ?? []), ...(found.length ? [fileId] : [])];
  const next: MenuDraft = { request: draft?.request ?? newId(), files, sections: [...(draft?.sections ?? [])] };
  for (const section of found) {
    const name = clean(section.name, 120);
    const dishes = section.dishes.map(dish => {
      const id = newId();
      if (dish.picture) pictures[id] = dish.picture;
      return {
        id, name: clean(dish.name, 160), description: clean(dish.description, 1000), checkName: !dish.nameSure,
        prices: dish.prices.map(price => ({ label: clean(price.label, 40), value: price.value === null ? '' : String(price.value), check: !price.sure })),
      };
    });
    // The same section on the next page goes on, it does not start again.
    const home = next.sections.findIndex(s => name && s.name.toLowerCase() === name.toLowerCase());
    if (home >= 0) next.sections[home] = { ...next.sections[home], dishes: [...next.sections[home].dishes, ...dishes] };
    else next.sections.push({ id: newId(), name, dishes });
  }
  return { draft: next, pictures };
}

const digits = (text: string) => text.replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) % 16)).trim();
/** Whole pounds, or null. */
export function priceOf(value: string): number | null {
  const text = digits(value);
  const price = /^\d{1,5}$/.test(text) ? Number(text) : NaN;
  return price >= 1 && price <= MAX_PRICE ? price : null;
}

export type DishProblem = 'name' | 'price' | 'size' | 'twice' | 'step' | 'check';
/** What still needs the owner, dish by dish. Empty means it can be confirmed. */
export function problemsOf(draft: MenuDraft): Map<string, DishProblem> {
  const problems = new Map<string, DishProblem>();
  const seen = new Set<string>();
  for (const section of draft.sections) for (const dish of section.dishes) {
    const name = dish.name.trim().toLowerCase();
    const prices = dish.prices.map(price => priceOf(price.value));
    const id = `${section.name.trim().toLowerCase()}\n${name}`;
    const labels = dish.prices.map(price => price.label.trim().toLowerCase());
    if (!name) problems.set(dish.id, 'name');
    else if (!prices.length || prices.includes(null)) problems.set(dish.id, 'price');
    else if (dish.prices.length > 1 && (labels.includes('') || new Set(labels).size < labels.length)) problems.set(dish.id, 'size');
    else if (dish.prices.length > 1 && Math.max(...prices as number[]) - Math.min(...prices as number[]) > MAX_STEP) problems.set(dish.id, 'step');
    else if (seen.has(id)) problems.set(dish.id, 'twice');
    else if (dish.checkName || dish.prices.some(price => price.check)) problems.set(dish.id, 'check');
    seen.add(id);
  }
  return problems;
}

export const countDishes = (draft: MenuDraft) => draft.sections.reduce((sum, section) => sum + section.dishes.length, 0);

export interface ConfirmedDish { section: string; name: string; description: string; price: number; sizes: { name: string; price: number }[] }
/** What the database gets. Only for a draft without problems. */
export function confirmedDishes(draft: MenuDraft, noName: string): ConfirmedDish[] {
  return draft.sections.flatMap(section => section.dishes.map(dish => {
    const prices = dish.prices.map(price => priceOf(price.value)!);
    return {
      section: section.name.trim() || noName, name: dish.name.trim(), description: dish.description.trim(), price: Math.min(...prices),
      sizes: dish.prices.length > 1 ? dish.prices.map((price, i) => ({ name: price.label.trim(), price: prices[i] })) : [],
    };
  }));
}

export function changeDish(draft: MenuDraft, id: string, change: (dish: DraftDish) => DraftDish | null): MenuDraft {
  return { ...draft, sections: draft.sections.map(section => ({ ...section, dishes: section.dishes.flatMap(dish => (dish.id === id ? change(dish) ?? [] : [dish])) })).filter(section => section.dishes.length) };
}

export function loadMenuDraft(store: Store, restaurantId: string): MenuDraft | null {
  try {
    const draft = JSON.parse(store.getItem(key(restaurantId)) ?? 'null') as MenuDraft | null;
    const good = draft && typeof draft.request === 'string' && Array.isArray(draft.files) && Array.isArray(draft.sections)
      && draft.sections.every(s => typeof s.name === 'string' && Array.isArray(s.dishes) && s.dishes.every(d => typeof d.id === 'string' && typeof d.name === 'string' && Array.isArray(d.prices)));
    if (!good) return null;
    if (draft.pending && (typeof draft.pending.section !== 'string' || typeof draft.pending.size !== 'string')) return null;
    return draft;
  } catch { return null; }
}
/** False when this browser cannot keep the list across a reload. */
export function saveMenuDraft(store: Store, restaurantId: string, draft: MenuDraft | null): boolean {
  try {
    if (draft) store.setItem(key(restaurantId), JSON.stringify(draft)); else store.removeItem(key(restaurantId));
    return true;
  } catch { return false; }
}

/** A mark left while reading. Found on a fresh page, it means the last reading took the tab down. */
export function markReading(store: Store, restaurantId: string, on: boolean): void {
  try { if (on) store.setItem(busyKey(restaurantId), '1'); else store.removeItem(busyKey(restaurantId)); } catch { /* This visit only. */ }
}
export function readingBrokeOff(store: Store, restaurantId: string): boolean {
  try { return store.getItem(busyKey(restaurantId)) !== null; } catch { return false; }
}
