import type { Cuisine, Restaurant, Vertical } from '../data/types';
import { ALL_LOCALES, translateForLocale } from '../i18n';
import type { Locale } from '../store/session';
import { catalogSearchText } from './catalogSearch';

type RestaurantTaxonomy = Pick<Restaurant, 'cuisines' | 'cuisineLabel' | 'verticalId'>;
type VerticalNames = Pick<Vertical, 'nameAr' | 'nameEn'> & { id: string };
const verticals = ['food', 'grocery', 'pharmacy'] as const;

const normalize = (value: string) => value.trim().normalize('NFC').toLowerCase().replace(/[-_]/g, ' ');
const aliases = new Map<string, Set<string>>();

function matchesCategory(key: string, value: string): boolean {
  let labels = aliases.get(key);
  if (!labels) {
    labels = new Set([normalize(key.split('.')[1])]);
    for (const locale of ALL_LOCALES) {
      const label = translateForLocale(locale, key);
      if (label !== key) labels.add(normalize(label));
    }
    aliases.set(key, labels);
  }
  return labels.has(normalize(value));
}

/** Keep server names where supplied for the requested language or a custom vertical. */
export function verticalLabel(vertical: VerticalNames, locale: Locale): string {
  const name = locale === 'ar' ? vertical.nameAr || vertical.nameEn : vertical.nameEn || vertical.nameAr;
  const known = verticals.find(id => id === vertical.id);
  if (!known) return name;
  const key = 'vertical.' + known;
  if ((locale === 'ar' && vertical.nameAr) || (locale === 'en' && vertical.nameEn)) return name;
  if (name && !matchesCategory(key, name)) return name;
  return translateForLocale(locale, key);
}

/**
 * Only translate a complete caption when its pieces match this merchant's
 * recorded categories. Bespoke descriptions are kept in the merchant's words.
 */
export function restaurantCuisineLabel(restaurant: RestaurantTaxonomy, locale: Locale): string {
  const source = restaurant.cuisineLabel || '';
  const categories = restaurant.verticalId && restaurant.verticalId !== 'food'
    ? ['vertical.' + restaurant.verticalId]
    : (restaurant.cuisines ?? []).map(cuisine => 'cuisine.' + cuisine);
  const keys = categories.filter(key => translateForLocale('en', key) !== key);
  if (!keys.length) return source;
  if (!source.trim()) return keys.map(key => translateForLocale(locale, key)).join(' · ');
  const localized: string[] = [];
  for (const token of source.split(/\s*[·,،|/]\s*/u)) {
    const key = keys.find(candidate => matchesCategory(candidate, token));
    if (!key) return source;
    localized.push(translateForLocale(locale, key));
  }
  return localized.join(' · ');
}

const localSpellings: Record<string, readonly string[]> = {
  'al-mayass-lebanese-restaurant': ['المياس', 'الماياس', 'El Mayas', 'Al Mayas', 'El Mayass'],
  'portotino': ['Portotino', 'Porto Fino', 'بورتوفينو', 'بورتو فينو'],
};

/** Both the merchant's wording and translated category names are searchable. */
export function restaurantMatchesQuery(
  restaurant: Pick<Restaurant, 'name' | 'cuisineLabel'> & { cuisines?: Cuisine[]; slug?: string },
  query: string, locale: Locale,
): boolean {
  const needle = catalogSearchText(normalize(query));
  if (!needle) return false;
  const matches = (value: string) => !!value && catalogSearchText(normalize(value)).includes(needle);
  if (matches(restaurant.name) || matches(restaurant.cuisineLabel)) return true;
  if (restaurant.slug && Object.hasOwn(localSpellings, restaurant.slug) &&
      localSpellings[restaurant.slug].some(matches)) return true;
  return (restaurant.cuisines ?? []).some(cuisine => {
    const key = 'cuisine.' + cuisine;
    const translatedMatch = (language: Locale) => {
      const label = translateForLocale(language, key);
      return label !== key && matches(label);
    };
    return translatedMatch(locale) || ALL_LOCALES.some(language => language !== locale && translatedMatch(language));
  });
}

/** Only the complete offer shipped with the catalog has a known localized equivalent. */
export function restaurantPromotionLabel(promotion: string | undefined, locale: Locale): string | undefined {
  return promotion === translateForLocale('en', 'promo.firstOrder20')
    ? translateForLocale(locale, 'promo.firstOrder20')
    : promotion;
}
