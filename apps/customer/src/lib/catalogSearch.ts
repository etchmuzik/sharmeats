import type { ItemFlag, MenuItem } from '../data/types';

/** Keep user text literal when it reaches SQL LIKE/ILIKE patterns. */
export function escapeCatalogPattern(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_')
    .replaceAll('*', '\\*');
}

/** Restore the visibility-scoped RPC's ranking after hydrating full item rows. */
export function orderCatalogItems(ids: string[], items: MenuItem[]): MenuItem[] {
  const byId = new Map(items.map((entry) => [entry.id, entry]));
  return ids.flatMap((id) => {
    const entry = byId.get(id);
    return entry ? [entry] : [];
  });
}

/** Dietary filters describe a dish the customer can order, not a menu-wide union. */
export function itemMatchesEveryFlag(item: MenuItem, flags: ItemFlag[]): boolean {
  return item.isAvailable && flags.every((flag) => item.flags.includes(flag));
}

const equivalents = [
  ['pizza', 'بيتزا'], ['burger', 'برجر', 'برغر'], ['pasta', 'مكرونة', 'مكرونه'],
  ['chicken', 'فراخ', 'دجاج'], ['fish', 'سمك'], ['shrimp', 'جمبري'], ['coffee', 'قهوة'],
  ['koshary', 'koshari', 'كشري'], ['shawarma', 'شاورما'], ['sushi', 'سوشي'],
];

/** Exact dish aliases only. Do not change names or translate a free text query. */
export function dishTerms(query: string) {
  const value = query.trim().toLowerCase();
  const match = equivalents.find(group => group.includes(value));
  return [value, ...(match ?? []).filter(term => term !== value)];
}

export type SearchFilter = {
  flags: ItemFlag[];
  restaurantIds?: Set<string>;
  cancelled?: () => boolean;
};

export function matchesDish(item: MenuItem, filter?: SearchFilter) {
  return itemMatchesEveryFlag(item, filter?.flags ?? []) &&
    (!filter?.restaurantIds || filter.restaurantIds.has(item.restaurantId));
}
