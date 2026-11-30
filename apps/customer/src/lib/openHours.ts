import type { Restaurant, RestaurantAvailability } from '../data/types';
import type { Locale } from '../store/session';

export function effectiveIsOpen(r: Restaurant): boolean {
  return r.availability === undefined ? r.isOpen : r.availability?.isOpen === true;
}

export function availabilityLabel(r: Restaurant): 'restaurant.availabilityUnknown' | 'restaurant.ordersPaused' | 'restaurant.closed' {
  if (r.availability === null) return 'restaurant.availabilityUnknown';
  return r.availability?.reason === 'paused' ? 'restaurant.ordersPaused' : 'restaurant.closed';
}

/** A restaurant's hours always refer to Cairo, including for visiting customers. */
export function cairoTime(at: number, locale: Locale, withDay = false): string {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : locale, {
    timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit', ...(withDay ? { weekday: 'short' as const } : {}),
  }).format(at);
}

export function upcomingSlots(now: number): number[] {
  const halfHour = 30 * 60_000;
  const first = (Math.floor(now / halfHour) + 1) * halfHour;
  return Array.from({ length: 8 }, (_, i) => first + i * halfHour);
}

export function fixtureAvailability(r: Restaurant, at: number): RestaurantAvailability {
  return { isOpen: r.isOpen, reason: r.isOpen ? 'open' : 'manual_closed', evaluatedAt: at, nextOpenAt: null, scheduleConfigured: false };
}
