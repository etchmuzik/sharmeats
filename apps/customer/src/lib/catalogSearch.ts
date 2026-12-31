import type { ItemFlag, MenuItem, VerticalId } from '../data/types';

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

/** Search only. Preserve the merchant's spelling in captions and order data. */
export function catalogSearchText(text: string) {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, digit => String(digit.charCodeAt(0) & 15))
    .normalize('NFD').replace(/[\u0300-\u036f\u0640\u064b-\u065f]/g, '').toLowerCase().trim();
}

// English and Egyptian Arabic are first so a visitor can find either menu
// without issuing a separate network search for every supported language.
const equivalents = [
  [['pizza', 'بيتزا'], ['пицца']],
  [['burger', 'برجر', 'برغر'], ['бургер']],
  [['pasta', 'مكرونة', 'مكرونه'], ['паста', 'nudeln']],
  [['chicken', 'فراخ', 'دجاج'], ['курица', 'pollo', 'hähnchen']],
  [['fish', 'سمك'], ['рыба', 'pesce', 'fisch']],
  [['shrimp', 'جمبري'], ['جمبرى', 'креветки', 'gamberi', 'garnelen']],
  [['coffee', 'قهوة'], ['قهوه', 'кофе', 'caffè', 'kaffee']],
  [['koshary', 'كشري', 'koshari'], ['كشرى']],
  [['shawarma', 'شاورما'], ['شاورمة', 'шаурма', 'schawarma']],
  [['sushi', 'سوشي'], ['суши']],
];

const dishAliases = new Map(equivalents.flatMap(([primary, extra]) =>
  [...primary, ...extra].map(term => [catalogSearchText(term), primary] as const)));

/** Exact dish aliases only. Do not change names or translate a free text query. */
export function dishTerms(query: string) {
  const value = query.trim().toLowerCase();
  const match = dishAliases.get(catalogSearchText(value));
  return match ? [...new Set([value, ...match])].slice(0, 3) : [value];
}

/** In-menu filtering is local, so it can check all spellings without extra requests. */
const menuAliases = new Map([...equivalents.map(group => group.flat()), ['pepsi', 'بيبسي'], ['lipton', 'ليبتون'],
  ['chipsy', 'شيبسي'], ['domty', 'دومتي'],
].flatMap(group => {
  const words = group.map(catalogSearchText);
  return words.map(term => [term, words] as const);
}));

// In food menus, بيتي describes home cooking and molto is an ordinary Italian word.
const groceryBrands = [['beyti', 'بيتي'], ['molto', 'مولتو']];
export function menuSearchWords(query: string, vertical?: VerticalId): string[][] {
  return catalogSearchText(query).split(/\s+/).filter(Boolean).map(word => {
    const brand = vertical === 'grocery' ? groceryBrands.find(names => names.includes(word)) : undefined;
    return brand ?? menuAliases.get(word) ?? [word];
  });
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
