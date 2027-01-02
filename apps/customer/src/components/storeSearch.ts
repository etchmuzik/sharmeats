import type { StoreCatalogue, StoreProductName, StoreProduct } from '../data/supabase/storeCatalogues';
import { catalogSearchText, menuSearchWords } from '../lib/catalogSearch';
import { parseMealBudget } from '../lib/mealBudget';
import { storefronts } from '../lib/ownedStorefronts';
import { packLabel } from './retailCatalogue';

export function editionKey(rows: StoreCatalogue[]) {
  return JSON.stringify(rows.map(row => [row.store, row.edition, row.count]));
}

// Public catalogues have neither operating hours nor dietary certifications.
// Keep them out of every filtered search, including Open now and meal budgets.
export function storeSearchPlan(input: {
  query: string; focused: boolean; filters: number; matches: number;
  failed: boolean; pending: boolean; published: boolean; restaurantsReady: boolean;
  hasFood: boolean; requested: boolean;
}) {
  const { query, focused, filters, matches, failed, pending, published, restaurantsReady, hasFood, requested } = input;
  const allowed = !filters && !parseMealBudget(query);
  const directory = allowed && (failed || (query ? matches > 0 : !focused));
  const search = allowed && !failed && !pending && published && !matches && restaurantsReady
    && catalogSearchText(query).length >= 2;
  return {
    directory,
    awaitingDirectory: allowed && !!query && (failed || pending || matches > 0),
    searchProducts: search && (!hasFood || requested),
    offerProducts: search && hasFood && !requested,
  };
}

export function indexStoreNames(products: StoreProductName[]) {
  return products.map(product => ({
    product,
    text: catalogSearchText([product.name, product.unit, product.unit.replace(/\s+/g, ''), packLabel(product.unit, 'ar'),
      product.sku].join(' ')),
  }));
}

export function matchStoreNames(index: ReturnType<typeof indexStoreNames>, query: string) {
  const normalized = catalogSearchText(query);
  if (normalized.length < 2) return [];
  const matches: StoreProductName[] = [];
  const exact: StoreProductName[] = [];
  const words = new Map<string, string[][]>();
  for (const { product, text } of index) {
    const vertical = storefronts[product.store].vertical;
    let terms = words.get(vertical);
    if (!terms) {
      terms = menuSearchWords(query, vertical);
      words.set(vertical, terms);
    }
    if (!terms.every(group => group.some(term => text.includes(term)))) continue;
    if (text.startsWith(normalized) || catalogSearchText(product.sku) === normalized) exact.push(product);
    else matches.push(product);
  }
  return exact.concat(matches);
}

// Send only the public SKU to the route. Resolve it against the newly loaded
// edition. A withdrawn SKU cannot reopen an old product or display an old price.
export function initialProductSelection(products: StoreProduct[], sku?: string | string[]) {
  if (typeof sku !== 'string' || !/^SE-(MA|GR|PH)-[0-9A-F]{14}$/.test(sku)) return { query: '', detail: null };
  const detail = products.find(p => p.sku === sku) ?? null;
  return { query: detail?.name ?? sku, detail };
}

export const moreProducts = {
  en: 'More products', ar: 'منتجات أكتر', de: 'Weitere Produkte', it: 'Altri prodotti', ru: 'Ещё товары',
};
