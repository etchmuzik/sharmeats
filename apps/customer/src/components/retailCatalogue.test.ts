import { describe, expect, it } from 'vitest';
import type { StoreProduct } from '../data/supabase/storeCatalogues';
import { bakeryProducts, filterProducts, indexProducts, productText } from './retailCatalogue';
import en from '../i18n/locales/en.json';
import ar from '../i18n/locales/ar.json';
import itLocale from '../i18n/locales/it.json';
import ru from '../i18n/locales/ru.json';
import de from '../i18n/locales/de.json';

const drink: StoreProduct = {
  sku: 'cola-small', name: 'Pepsi', section: 'Drinks', sectionAr: 'مشروبات', unit: '330 ml',
  priceEgp: 18, image: '', description: 'Cola in a can', descriptionAr: 'كولا في عبوة معدنية',
};
const other = { ...drink, sku: 'cola-large', unit: '1 L', name: 'Pepsi Max' };
const snack = { ...drink, sku: 'snack', name: 'Chipsy', section: 'Snacks', sectionAr: 'تسالي',
  unit: '50 g', description: 'Potato chips', descriptionAr: 'شرائح بطاطس' };

describe('read-only retail catalogue', () => {
  it('finds names, sections, descriptions and pack sizes across scripts within one product', () => {
    const index = indexProducts([drink, other, snack]);
    const find = (query: string) => filterProducts(index, 'market', query, null).items;
    expect(find('بيبسي ٣٣٠ml')).toEqual([drink]);
    expect(find('Drinks ۳۳۰ كولا')).toEqual([drink]);
    expect(find('مشروبات max')).toEqual([other]);
    expect(find('تَسَـالي potato 50')).toEqual([snack]);
    expect(find('بيبسي potato')).toEqual([]);
    expect(find('   ')).toEqual([drink, other, snack]);
  });

  it('shares public product translations without broadening the selected shelf', () => {
    const milk = { ...drink, name: 'Almarai Full Cream Milk', section: 'Milk', unit: '1 L' };
    const oil = { ...drink, name: 'Borges Olive Oil Classic', section: 'Oils and ghee', unit: '500 ml' };
    const shampoo = { ...drink, name: 'Dove Shampoo Nourishing Oil Care', section: 'Hair care', unit: '180 ml' };
    const paste = { ...drink, name: 'Signal Original Complete 8 Toothpaste', section: 'Oral care', unit: '75 ml' };
    const groceries = indexProducts([milk, oil]);
    const pharmacy = indexProducts([shampoo, paste]);
    expect(filterProducts(groceries, 'groceries', 'لبن المراعي ١ لتر', null).items).toEqual([milk]);
    expect(filterProducts(groceries, 'groceries', 'زيت زيتون', null).items).toEqual([oil]);
    expect(filterProducts(groceries, 'groceries', 'Молоко', oil.section)).toMatchObject({ total: 1, items: [] });
    expect(filterProducts(pharmacy, 'pharmacy', 'شامبو دوف', null).items).toEqual([shampoo]);
    expect(filterProducts(pharmacy, 'pharmacy', 'معجون أسنان', null).items).toEqual([paste]);
    expect(filterProducts(pharmacy, 'pharmacy', 'Zahnpasta', null).items).toEqual([paste]);
  });

  it('counts the current query across categories even if the selected shelf is empty', () => {
    const index = indexProducts([drink, other, snack]);
    expect([...index.categories.keys()]).toEqual(['Drinks', 'Snacks']);
    const filtered = filterProducts(index, 'market', 'cola', 'Snacks');
    expect(filtered.items).toEqual([]);
    expect(filtered.counts.get('Drinks')).toBe(2);
    expect(filtered.total).toBe(2);
    expect(filterProducts(index, 'market', '', 'Snacks').items).toEqual([snack]);
  });

  it('includes only finished bakery sections, keeping the original products and prices', () => {
    const baked = ['Bakery', 'Bread', 'Toast and sliced bread'].map((section, i) => ({
      ...snack, section, sku: 'b' + i, name: 'Bakery item ' + i, priceEgp: 14 + i,
    }));
    const mixed = [...baked, ...['Baking', 'Sugar and baking', 'Dessert ingredients'].map(section => ({ ...snack, section }))];
    expect(bakeryProducts(mixed)).toEqual(baked);
    expect(bakeryProducts(mixed)[0]).toBe(mixed[0]);
    expect(bakeryProducts([])).toEqual([]);
    expect(filterProducts(indexProducts(bakeryProducts(mixed)), 'groceries', 'b2', null).items).toEqual([baked[2]]);
  });

  it('retains the last SKU in a large snapshot and keeps snapshots independent', () => {
    const first = indexProducts(Array.from({ length: 1159 }, (_, i) => ({ ...drink, sku: 'can-' + i })));
    const second = indexProducts([snack]);
    expect(filterProducts(first, 'market', '', null).total).toBe(1159);
    expect(filterProducts(first, 'market', 'can-1158', null).items.map(row => row.sku)).toEqual(['can-1158']);
    expect(filterProducts(second, 'groceries', 'can-1158', null).items).toEqual([]);
    expect(filterProducts(indexProducts([]), 'pharmacy', '', null).items).toEqual([]);
  });

  it('uses the selected language with an English fallback', () => {
    expect(productText(drink, 'ar')).toEqual({ section: drink.sectionAr, description: drink.descriptionAr });
    for (const locale of ['en', 'it', 'ru', 'de'] as const) {
      expect(productText(drink, locale)).toEqual({ section: drink.section, description: drink.description });
    }
    expect(productText({ ...drink, sectionAr: '', descriptionAr: ' ' }, 'ar')).toEqual(productText(drink, 'en'));
  });

  it('includes the personal care description, section labels and product controls in all five languages', () => {
    for (const dictionary of [en, ar, itLocale, ru, de]) {
      for (const key of Object.keys(en).filter(key => key.startsWith('retail.'))) {
        expect(dictionary[key as keyof typeof en].trim()).not.toHaveLength(0);
      }
      expect(dictionary['retail.products']).toContain('{count}');
    }
  });
});
