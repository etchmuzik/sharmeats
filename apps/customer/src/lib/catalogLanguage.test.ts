import { describe, expect, it, vi } from 'vitest';
import type { Cuisine } from '../data/types';
import { ALL_LOCALES, translateForLocale } from '../i18n';
import { restaurantCuisineLabel, restaurantMatchesQuery, restaurantPromotionLabel, verticalLabel } from './catalogLanguage';

vi.mock('../store/session', () => ({ useSession: {} }));

const kitchen = {
  name: 'Trattoria del Mare', verticalId: 'food' as const,
  cuisines: ['italian', 'seafood'] as Cuisine[], cuisineLabel: 'Italian · Seafood',
};

describe('catalog language', () => {
  it('renders verified categories in each supported locale and can display them when the caption is blank', () => {
    for (const locale of ALL_LOCALES) {
      const expected = ['italian', 'seafood'].map(c => translateForLocale(locale, 'cuisine.' + c)).join(' · ');
      expect(restaurantCuisineLabel(kitchen, locale)).toBe(expected);
      expect(restaurantCuisineLabel({ ...kitchen, cuisineLabel: '' }, locale)).toBe(expected);
    }
  });

  it('recognizes category captions supplied in another supported language, case and separator', () => {
    const caption = { ...kitchen, cuisines: ['cafe', 'asian'] as Cuisine[], cuisineLabel: 'CAFÉ / Asiatisch' };
    expect(restaurantCuisineLabel(caption, 'ar')).toBe('مقهى · آسيوي');
  });

  it('keeps an original merchant phrase intact and never guesses from a partial match or mismatched taxonomy', () => {
    for (const text of ['Italian · Wood-fire pizza', 'A Taste of Seafood', 'Egyptian', 'مطبخ العائلة · Seafood']) {
      expect(restaurantCuisineLabel({ ...kitchen, cuisineLabel: text }, 'it')).toBe(text);
    }
    expect(restaurantCuisineLabel({ ...kitchen, cuisines: [], cuisineLabel: 'Seafood' }, 'ar')).toBe('Seafood');
    expect(restaurantCuisineLabel({ ...kitchen, cuisines: ['future' as Cuisine], cuisineLabel: '' }, 'ar')).toBe('');
  });

  it('searches by restaurant name, merchant wording, and translated structured cuisine', () => {
    const restaurant = { ...kitchen, cuisineLabel: 'Wood-fire kitchen' };
    for (const query of ['trattoria', 'wood-fire', translateForLocale('ar', 'cuisine.seafood')]) {
      expect(restaurantMatchesQuery(restaurant, query, 'ar')).toBe(true);
    }
    expect(restaurantMatchesQuery(restaurant, 'burgers', 'ar')).toBe(false);
  });

  it('finds a cuisine in English or Arabic regardless of the current interface language', () => {
    const restaurant = { ...kitchen, cuisineLabel: 'Wood-fire kitchen' };
    for (const locale of ALL_LOCALES) {
      expect(restaurantMatchesQuery(restaurant, 'Seafood', locale)).toBe(true);
      expect(restaurantMatchesQuery(restaurant, translateForLocale('ar', 'cuisine.seafood'), locale)).toBe(true);
    }
  });

  it('prefers supplied English and Arabic vertical names and translates known service names in other locales', () => {
    const groceries = { id: 'grocery', nameEn: 'Groceries', nameAr: 'بقالة' };
    expect(verticalLabel(groceries, 'en')).toBe('Groceries');
    expect(verticalLabel(groceries, 'ar')).toBe('بقالة');
    expect(verticalLabel(groceries, 'de')).toBe('Lebensmittel');
    expect(verticalLabel({ ...groceries, nameAr: '' }, 'ar')).toBe('بقالة');
    expect(restaurantCuisineLabel({ verticalId: 'pharmacy', cuisineLabel: 'Pharmacy', cuisines: [] }, 'ru')).toBe('Аптека');
  });

  it('retains custom or unknown vertical names from the catalog', () => {
    const special = { id: 'grocery', nameEn: 'The Green Market', nameAr: 'السوق الأخضر' };
    expect(verticalLabel(special, 'de')).toBe('The Green Market');
    expect(verticalLabel({ ...special, id: 'market_pop_up' }, 'ar')).toBe('السوق الأخضر');
  });
});

describe('restaurant promotion text', () => {
  it('translates the complete stock offer and keeps every other qualification verbatim', () => {
    const stock = '20% off first order';
    expect(restaurantPromotionLabel(stock, 'en')).toBe(stock);
    expect(restaurantPromotionLabel(stock, 'ar')).toBe('خصم ٢٠٪ على أول طلب');
    for (const locale of ALL_LOCALES) {
      expect(restaurantPromotionLabel(stock, locale)).toBe(translateForLocale(locale, 'promo.firstOrder20'));
      for (const custom of [stock + ' over EGP 200', '10% off first order', '20% off every order', 'خصم خاص']) {
        expect(restaurantPromotionLabel(custom, locale)).toBe(custom);
      }
    }
    expect(restaurantPromotionLabel(undefined, 'ar')).toBeUndefined();
  });
});
