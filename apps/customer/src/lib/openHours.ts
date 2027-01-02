import type { CheckoutDeliverySlot, Restaurant, RestaurantAvailability } from '../data/types';
import { isIndependentPurchase } from './independentPurchase';
import type { Locale } from '../store/session';

export function effectiveIsOpen(r: Restaurant): boolean {
  if (r.menuOnly) return false;
  return r.availability === undefined ? r.isOpen : r.availability?.isOpen === true;
}

export function openRestaurants(restaurants: readonly Restaurant[]): Restaurant[] {
  return restaurants.filter(effectiveIsOpen);
}

export function checkoutTimeAvailable(restaurant: Restaurant | null, selected: number | null, openSlots: readonly number[]): boolean {
  if (!restaurant || restaurant.menuOnly || restaurant.availability === null) return false;
  if (selected === null) return effectiveIsOpen(restaurant);
  if (isIndependentPurchase(restaurant.id)) return false;
  const now = restaurant.availability?.evaluatedAt ?? Date.now();
  return selected > now && openSlots.includes(selected);
}

export function emptyDeliverySlotsLabel(hasAddress: boolean, complete: boolean, slots: CheckoutDeliverySlot[] | null) {
  if (!hasAddress) return 'address.chooseAddress';
  if (!complete) return 'checkout.slotsUnverified';
  const reason = slots?.[0]?.reason;
  if (slots?.some(slot => slot.reason !== reason)) return 'checkout.noAvailableSlots';
  switch (reason) {
    case 'route_unverified': return 'checkout.slotRouteUnverified';
    case 'scheduling_disabled': return 'checkout.schedulingDisabled';
    case 'out_of_range': return 'error.outOfRange';
    default: return 'checkout.noAvailableSlots';
  }
}

export function availabilityLabel(r: Restaurant): 'restaurant.availabilityUnknown' | 'restaurant.ordersPaused' | 'restaurant.closed' | 'purchase.paused' {
  if (r.menuOnly) return 'restaurant.closed';
  if (r.availability === null) return 'restaurant.availabilityUnknown';
  if (isIndependentPurchase(r.id)) return 'purchase.paused';
  return r.availability?.reason === 'paused' ? 'restaurant.ordersPaused' : 'restaurant.closed';
}

// Customer-facing status is about ordering through this app. Keep the
// detailed reason for checkout and scheduling decisions.
export function restaurantStatus(r: Restaurant) {
  if (r.menuOnly) return 'restaurant.closed';
  if (r.availability === null) return 'restaurant.availabilityUnknown';
  if (!effectiveIsOpen(r)) return 'restaurant.closed';
  return r.isOpen24h && !r.availability?.scheduleConfigured ? 'restaurant.open24h' : 'restaurant.open';
}

export function storeStatus(rows: Restaurant[]) {
  if (rows.length && rows.every(effectiveIsOpen)) return 'restaurant.open';
  if (rows.length && rows.every(r => restaurantStatus(r) === 'restaurant.closed')) return 'restaurant.closed';
  // Branches may disagree. Resolve the actual pickup for the chosen pin on tap.
  return 'store.checkAvailability';
}

/** A restaurant's hours always refer to Cairo, including for visiting customers. */
export function cairoTime(at: number, locale: Locale, withDay = false): string {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : locale, {
    timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit', ...(withDay ? { weekday: 'short' as const } : {}),
  }).format(at);
}

export function confirmedDeliveryTime(at: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : locale, {
    timeZone: 'Africa/Cairo', weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(at);
}

export function deliveryTimeLabels(times: number[], locale: Locale): Map<number, string> {
  const labels = new Map(times.map(time => [time, cairoTime(time, locale, true)]));
  const counts = new Map<string, number>();
  for (const label of labels.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
  // At the autumn clock change two valid instants can share a local date and time.
  for (const [time, label] of labels) {
    if (counts.get(label) === 1) continue;
    labels.set(time, confirmedDeliveryTime(time, locale));
  }
  return labels;
}

export function upcomingSlots(now: number): number[] {
  const halfHour = 30 * 60_000;
  const first = (Math.floor(now / halfHour) + 1) * halfHour;
  return Array.from({ length: 8 }, (_, i) => first + i * halfHour);
}

export function fixtureAvailability(r: Restaurant, at: number): RestaurantAvailability {
  return { isOpen: r.isOpen, reason: r.isOpen ? 'open' : 'manual_closed', evaluatedAt: at, nextOpenAt: null, scheduleConfigured: false };
}
