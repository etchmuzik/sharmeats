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

// Catalogue access is separate from ordering and video access. Only a
// published personal care catalogue can add this extra browse shortcut.
export function listedHomeServices(services: HomeService[], pharmacyPublished: boolean): HomeService[] {
  if (!pharmacyPublished || services.includes('pharmacy')) return services;
  const listed = [...services];
  listed.splice(listed.indexOf('grocery') + 1, 0, 'pharmacy');
  return listed;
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
