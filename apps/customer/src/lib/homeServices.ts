import type { Vertical, VerticalId } from '../data/types';
import type { Locale } from '../store/session';

export type HomeService = VerticalId | 'meals' | 'chef';
export type ReelService = Exclude<HomeService, 'pharmacy'>;

// Restaurants and the two kitchen flows have public entry points. Only the
// server decides whether any additional commerce category can appear.
export function homeServices(verticals: Vertical[]): HomeService[] {
  const ids = new Set<HomeService>(['food']);
  for (const { id } of verticals) ids.add(id);
  ids.add('meals');
  ids.add('chef');
  return [...ids];
}

export function serviceDestination(service: HomeService) {
  if (service === 'food') return '/(tabs)/browse' as const;
  if (service === 'meals' || service === 'chef') {
    return { pathname: '/kitchens', params: { service } } as const;
  }
  return { pathname: '/vertical/[id]', params: { id: service } } as const;
}

export const serviceActions = {
  food: 'cart.browse',
  grocery: 'services.shop',
  meals: 'services.meals',
  chef: 'services.chef',
} as const;

export const reelLanguage = (locale: Locale) => locale === 'ar' ? 'ar' : 'en';
