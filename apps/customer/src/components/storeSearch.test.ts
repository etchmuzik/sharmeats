import { describe, expect, it } from 'vitest';
import { editionKey, indexStoreNames, initialProductSelection, matchStoreNames, moreProducts, storeSearchPlan } from './storeSearch';
import type { StoreProduct, StoreProductName } from '../data/supabase/storeCatalogues';

const plan = (patch: Partial<Parameters<typeof storeSearchPlan>[0]> = {}) => storeSearchPlan({
  query: 'Almarai', focused: true, filters: 0, matches: 0, failed: false,
  pending: false, published: true, restaurantsReady: true, hasFood: false, requested: false, ...patch,
});
const milk: StoreProductName = { store: 'groceries', sku: 'SE-GR-0123456789ABCD', name: 'Almarai Full Cream Milk', unit: '1 L' };
const juice: StoreProductName = { ...milk, sku: 'SE-GR-0123456789ABCE', name: 'Juice by Almarai', unit: '250 ml' };
const can: StoreProductName = { store: 'market', sku: 'SE-MA-0123456789ABCF', name: 'Pepsi', unit: '330 ml' };
const index = indexStoreNames([juice, milk, can]);

describe('Browse public store lookup', () => {
  it('keeps a failed lookup retryable during typing, and never treats it as an empty response', () => {
    expect(plan({ failed: true, published: false })).toMatchObject({
      directory: true, awaitingDirectory: true, searchProducts: false, offerProducts: false,
    });
    expect(plan({ query: '', failed: true })).toMatchObject({ directory: true, searchProducts: false });
    expect(plan({ pending: true })).toMatchObject({ awaitingDirectory: true, searchProducts: false });
    expect(plan({ query: 'Pharmacy', matches: 1 })).toMatchObject({
      directory: true, awaitingDirectory: true, searchProducts: false,
    });
  });

  it('only auto-loads names after an unmatched query has settled', () => {
    expect(plan().searchProducts).toBe(true);
    for (const patch of [
      { query: '' }, { query: 'x' }, { query: 'under EGP 200' }, { query: 'تحت ٢٠٠ جنيه' },
      { restaurantsReady: false }, { hasFood: true }, { published: false }, { filters: 1 }, { matches: 1 },
    ]) expect(plan(patch).searchProducts).toBe(false);
    expect(plan({ hasFood: true }).offerProducts).toBe(true);
    expect(plan({ hasFood: true, requested: true }).searchProducts).toBe(true);
    expect(plan({ filters: 1, hasFood: true, requested: true, failed: true })).toMatchObject({
      directory: false, searchProducts: false, offerProducts: false, awaitingDirectory: false,
    });
  });

  it('allows explicit lookups alongside store cards and when food search is unavailable', () => {
    for (const patch of [{ query: 'bread', matches: 1 }, { restaurantsReady: false }]) {
      expect(plan(patch)).toMatchObject({ searchProducts: false, offerProducts: true });
      expect(plan({ ...patch, requested: true })).toMatchObject({ searchProducts: true, offerProducts: false });
    }
    for (const blocker of [{ failed: true }, { pending: true }, { published: false }, { filters: 1 },
      { query: 'under EGP 200' }, { query: 'x' }, { query: '' }]) {
      for (const requested of [true, false]) {
        expect(plan({ restaurantsReady: false, matches: 1, requested, ...blocker }))
          .toMatchObject({ searchProducts: false, offerProducts: false });
      }
    }
  });

  it('finds everyday products by local names in the correct stores, preserving packs and word boundaries', () => {
    const water = { ...can, name: 'Aquafina Mineral Water', unit: '600 ml' };
    const baby = { ...can, name: "Johnson's Baby Shampoo Gold", unit: '200 ml' };
    const shampoo = { ...can, store: 'pharmacy' as const, name: 'Dove Shampoo Nourishing Oil Care', unit: '180 ml' };
    const bread = { ...milk, name: 'Rich Bake Bread Balady with Bran Sourdough', unit: '4 pcs' };
    const oil = { ...milk, name: 'Shahd Corn Oil', unit: '800 ml' };
    const names = indexStoreNames([milk, water, baby, shampoo, bread, oil,
      { ...can, name: 'Kinder Tronky Milk Chocolate Filled With Cream' },
      { ...can, name: 'Sparkling Drink with Watermelon' },
      { ...can, name: 'Easy Care Baby Water Wipes' }, { ...can, name: 'Pioneer Children Water Canister' },
      { ...milk, name: 'Rich Bake Toast with Milk' }, { ...milk, name: 'Afia Tuna Chunks in Oil' },
      { ...milk, name: 'Aluminium Foil' }, { ...milk, name: 'Breadway Plain Toast' },
    ]);
    const find = (q: string) => matchStoreNames(names, q);
    for (const q of ['لَبَن المراعي', 'حليب المراعى ١ لتر', 'Milch', 'latte', 'молоко']) expect(find(q)).toEqual([milk]);
    for (const q of ['مياه معدنية', 'اكوافينا ٦٠٠ مل', 'Wasser', 'acqua', 'вода']) expect(find(q)).toEqual([water]);
    for (const q of ['عيش بلدي', 'خبز', 'Brot', 'pane', 'хлеб']) expect(find(q)).toEqual([bread]);
    for (const q of ['زيت', 'Öl', 'olio']) expect(find(q)).toEqual([oil]);
    expect(find('شامبو')).toEqual([baby, shampoo]);
    expect(find('شامبو دوف ١٨٠ مل')).toEqual([shampoo]);
    expect(find('шампунь 200ml')).toEqual([baby]);
    expect(find('شامبو المراعي')).toEqual([]);
  });

  it('finds products on different shelves by name, SKU, aliases and pack without matching across items', () => {
    expect(matchStoreNames(index, '  ALMARAI  ')).toEqual([milk, juice]);
    expect(matchStoreNames(index, 'milk 1L')).toEqual([milk]);
    expect(matchStoreNames(index, 'juice ٣٣٠ml')).toEqual([]);
    expect(matchStoreNames(index, 'بِيبسي ٣٣٠ مل')).toEqual([can]);
    expect(matchStoreNames(index, juice.sku)).toEqual([juice]);
    expect(matchStoreNames(index, ' ')).toEqual([]);
    expect(Object.keys(moreProducts).sort()).toEqual(['ar', 'de', 'en', 'it', 'ru']);
  });

  it('changes cache keys if a store is unpublished, reissued or resized', () => {
    const row = { store: milk.store, edition: 'a', count: 30 };
    const key = editionKey([row]);
    expect(editionKey([{ ...row }])).toBe(key);
    expect(editionKey([{ ...row, edition: 'b' }])).not.toBe(key);
    expect(editionKey([{ ...row, count: 31 }])).not.toBe(key);
    expect(editionKey([])).not.toBe(key);
  });

  it('opens a verified public SKU and resolves names and prices from the destination only', () => {
    const current: StoreProduct = {
      ...milk, name: 'Almarai Milk', priceEgp: 64, image: '', section: 'Milk', sectionAr: 'حليب',
      description: 'Milk', descriptionAr: 'حليب',
    };
    expect(initialProductSelection([current], milk.sku)).toEqual({ query: 'Almarai Milk', detail: current });
    expect(initialProductSelection([current], juice.sku)).toEqual({ query: juice.sku, detail: null });
    for (const bad of [undefined, [milk.sku], '../foo', 'Almarai']) {
      expect(initialProductSelection([current], bad)).toEqual({ query: '', detail: null });
    }
  });
});
