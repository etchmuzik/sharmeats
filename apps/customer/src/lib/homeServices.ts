import type { Restaurant, Vertical, VerticalId } from '../data/types';
import type { Locale } from '../store/session';
import { effectiveIsOpen } from './openHours';
import { readWithDeadline } from './readWithDeadline';

export type HomeService = VerticalId | 'meals' | 'chef';

/** An unknown lookup must not imply that shops are closed or hide another service. */
export async function storeAvailability(
  id: 'grocery' | 'pharmacy',
  visible: readonly Vertical[],
  list: () => Promise<Restaurant[]>,
): Promise<boolean | undefined> {
  if (!visible.some(v => v.id === id)) return false;
  try {
    const shops = (await readWithDeadline(list)).filter(r => r.verticalId === id && r.acceptsCash !== false);
    if (shops.some(effectiveIsOpen)) return true;
    return shops.some(r => r.availability === null) ? undefined : false;
  } catch {
    return undefined;
  }
}

// Restaurants and the two kitchen flows have public entry points. The server
// still controls store access and the pharmacy pilot.
export function homeServices(verticals: Vertical[]): HomeService[] {
  const ids = new Set<HomeService>(['food']);
  // The owner has opened the Grocery entry point. Only server-authorized
  // stores can populate it. Never presume that a future category has a reel.
  ids.add('grocery');
  if (verticals.some(v => v.id === 'pharmacy')) ids.add('pharmacy');
  ids.add('meals');
  ids.add('chef');
  return [...ids];
}

// The store directory has direct links. Keep an extra shopping route only
// for accounts with partner access, or when the directory is unavailable.
export function listedHomeServices(services: HomeService[], directoryHasGrocery: boolean, partnerAccess: boolean) {
  if (!directoryHasGrocery || partnerAccess) return services;
  return services.filter(service => service !== 'grocery');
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
  pharmacy: 'services.browsePharmacy',
  meals: 'services.meals',
  chef: 'services.chef',
} as const;

export const reelLanguage = (locale: Locale): 'en' | 'ar' => locale === 'ar' ? 'ar' : 'en';
