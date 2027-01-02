import { storefronts, type Storefront } from './ownedStorefronts';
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

// Exact translations for the English names in the public product catalogue.
// Store scope matters: milk chocolate isn't a dairy search and the Mart
// carries baby shampoo. Do not expand restaurant or menu queries here.
function productAliases(groups: string[][]) {
  return new Map(groups.flatMap(([name, ...aliases]) =>
    aliases.map(alias => [catalogSearchText(alias), name] as const)));
}

const shampoo = ['shampoo', 'شامبو', 'الشامبو', 'шампунь'];
const productsByStore = {
  groceries: productAliases([
    ['milk', 'لبن', 'اللبن', 'حليب', 'الحليب', 'milch', 'latte', 'молоко'],
    ['bread', 'عيش', 'العيش', 'خبز', 'الخبز', 'brot', 'pane', 'хлеб'],
    ['toast', 'توست', 'тост'], ['balady', 'بلدي', 'بلدى'],
    ['oil', 'زيت', 'الزيت', 'öl', 'olio'], ['olive', 'زيتون'],
    ['yogurt', 'زبادي', 'زبادى', 'joghurt', 'йогурт'],
    ['eggs', 'بيض', 'البيض', 'eier', 'uova', 'яйца'],
    ['cheese', 'جبنة', 'جبنه', 'جبن', 'käse', 'formaggio', 'сыр'],
    ['butter', 'زبدة', 'زبده', 'burro'], ['ghee', 'سمنة', 'سمنه', 'سمن'],
    ['rice', 'أرز', 'رز', 'reis', 'riso', 'рис'],
    ['sugar', 'سكر', 'zucker', 'zucchero', 'сахар'],
    ['honey', 'عسل', 'honig', 'miele', 'мёд'],
    ['tuna', 'تونة', 'تونه', 'thunfisch', 'tonno', 'тунец'],
    ['almarai', 'المراعي', 'المراعى', 'مراعي', 'مراعى'],
    ['juhayna', 'جهينة', 'جهينه'], ['danone', 'دانون'], ['heinz', 'هاينز'],
  ]),
  market: productAliases([
    shampoo, ['baby', 'أطفال', 'للأطفال'], ['johnson', 'جونسون'],
    ['water', 'مياه', 'المياه', 'ماء', 'مية', 'ميه', 'wasser', 'acqua', 'вода'],
    ['mineral', 'معدنية', 'معدنيه'], ['aquafina', 'أكوافينا'], ['dasani', 'داساني'], ['nestle', 'نستله'],
    ['tea', 'شاي', 'شاى', 'tee', 'чай'], ['juice', 'عصير', 'saft', 'succo', 'сок'],
    ['chocolate', 'شوكولاتة', 'شوكولاته', 'شيكولاتة', 'schokolade', 'cioccolato', 'шоколад'],
    ['coca cola', 'كوكاكولا'], ['nescafe', 'نسكافيه'], ['ariel', 'أريال'],
  ]),
  pharmacy: productAliases([
    shampoo, ['soap', 'صابون', 'صابونة', 'seife', 'sapone', 'мыло'],
    ['toothpaste', 'معجون', 'zahnpasta', 'dentifricio'],
    ['dove', 'دوف'], ['pantene', 'بانتين'], ['sunsilk', 'صانسيلك', 'سانسيلك'],
    ['nivea', 'نيفيا'], ['signal', 'سيجنال'], ['rexona', 'ريكسونا'],
  ]),
};

const translatedWords = new Set(Object.values(productsByStore).flatMap(words => [...words.keys()]));

// Name-only discovery has no category metadata. Exclude names where the
// word refers to an ingredient, fragrance or container, not the product.
const incidental: Record<string, RegExp> = {
  water: / (wipes|bottle|canister) /,
  milk: / (toast|bread|milk chocolate) /,
  oil: / (tuna|tomato|pickle|anchovy) /,
};

// Keep the ordinary substring search for names, SKUs, sections and pack
// sizes. Translations only match whole name tokens (oil ≠ foil, tea ≠ steak).
export function productNameTokens(name: string) {
  return ' ' + catalogSearchText(name).replace(/[^a-z0-9ء-يа-я]+/g, ' ')
    .replace(/\byoghurt\b/g, 'yogurt') + ' ';
}

export function productMatcher(query: string, store: Storefront) {
  const normalized = catalogSearchText(query);
  const phrase = store === 'pharmacy' && ['معجون اسنان', 'معجون الاسنان', 'зубная паста'].includes(normalized);
  const groups = menuSearchWords(phrase ? 'toothpaste' : query, storefronts[store].vertical);
  const checks = groups.map(terms => {
    const word = terms[0];
    // Normalized German “Öl” would also match “Cola” in unrelated stores.
    // A plain “ol” remains an ordinary partial search, e.g. for olives.
    const plainOl = word === 'ol' && !query.toLowerCase().normalize('NFC').split(/\s+/).includes('öl');
    if (!translatedWords.has(word) || plainOl) {
      return (text: string) => terms.some(term => text.includes(term));
    }
    const alias = productsByStore[store].get(word);
    const literal = ' ' + word + ' ';
    const token = ' ' + alias + ' ';
    return (_text: string, nameTokens: string) => nameTokens.includes(literal) ||
      (!!alias && nameTokens.includes(token) && !incidental[alias]?.test(nameTokens));
  });
  return (text: string, nameTokens: string) => checks.every(check => check(text, nameTokens));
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
