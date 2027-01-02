import type { StoreProduct } from '../data/supabase/storeCatalogues';
import { catalogSearchText, productMatcher, productNameTokens } from '../lib/catalogSearch';
import type { Storefront } from '../lib/ownedStorefronts';
import type { Locale } from '../store/session';

const arUnits = new Map(Object.entries({
  g: 'جم', kg: 'كجم', ml: 'مل', L: 'لتر', pc: 'قطعة', pcs: 'قطعة', 'tea bags': 'كيس شاي',
  wipes: 'منديل مبلل', rolls: 'لفة', bags: 'كيس', pads: 'فوطة', tissues: 'منديل',
}));

export function packLabel(unit: string, locale: Locale) {
  if (locale !== 'ar') return unit;
  return unit.replace(/[a-zA-Z]+(?: [a-zA-Z]+)*$/, label => arUnits.get(label) ?? label);
}

export function productText(product: StoreProduct, locale: Locale) {
  return {
    section: (locale === 'ar' && product.sectionAr.trim()) || product.section,
    description: (locale === 'ar' && product.descriptionAr.trim()) || product.description,
  };
}

// Keep the untouched product as the list item. Normalize both languages just once,
// and include compact pack sizes so a search for ٣٣٠ml can match “330 ml”.
export function indexProducts(products: StoreProduct[]) {
  const categories = new Map<string, StoreProduct>();
  const rows = products.map(product => {
    if (!categories.has(product.section)) categories.set(product.section, product);
    const text = catalogSearchText([
      product.name, product.section, product.sectionAr, product.unit, product.sku,
      product.description, product.descriptionAr, packLabel(product.unit, 'ar'), product.unit.replace(/\s+/g, ''),
    ].join(' '));
    return { product, text, nameTokens: productNameTokens(product.name) };
  });
  return { categories, rows };
}

export function filterProducts(index: ReturnType<typeof indexProducts>, store: Storefront, query: string, section: string | null) {
  const matches = productMatcher(query, store);
  const counts = new Map<string, number>();
  const items: StoreProduct[] = [];
  let total = 0;
  for (const { product, text, nameTokens } of index.rows) {
    if (!matches(text, nameTokens)) continue;
    total += 1;
    counts.set(product.section, (counts.get(product.section) ?? 0) + 1);
    if (section === null || section === product.section) items.push(product);
  }
  return { total, counts, items };
}

// Department names are the canonical English keys in both language editions.
// Keep the original SKU, unit, reference price and section on each item.
const bakery = new Set(['Bakery', 'Bread', 'Toast and sliced bread']);

export function isBakeryProduct(product: StoreProduct) {
  return bakery.has(product.section);
}

export function bakeryProducts(products: StoreProduct[]) {
  return products.filter(isBakeryProduct);
}
