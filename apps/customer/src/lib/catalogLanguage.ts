import type { Cuisine, Restaurant, Vertical } from '../data/types';
import { ALL_LOCALES, translateForLocale } from '../i18n';
import type { Locale } from '../store/session';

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

/** Both the merchant's wording and translated category names are searchable. */
export function restaurantMatchesQuery(
  restaurant: Pick<Restaurant, 'name' | 'cuisineLabel'> & { cuisines?: Cuisine[] },
  query: string, locale: Locale,
): boolean {
  const fields = [restaurant.name, restaurant.cuisineLabel,
    ...(restaurant.cuisines ?? []).flatMap(cuisine => [...new Set([locale, 'ar', 'en'] as const)].map(language => translateForLocale(language, 'cuisine.' + cuisine)))];
  const needle = normalize(query);
  return fields.some(value => value && normalize(value).includes(needle));
}

/** Only the complete offer shipped with the catalog has a known localized equivalent. */
export function restaurantPromotionLabel(promotion: string | undefined, locale: Locale): string | undefined {
  return promotion === translateForLocale('en', 'promo.firstOrder20')
    ? translateForLocale(locale, 'promo.firstOrder20')
    : promotion;
}
