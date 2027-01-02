import { expect, it } from 'vitest';
import { RESTAURANTS } from '../data/mock/restaurants';
import type { Restaurant, RestaurantAvailability } from '../data/types';
import { availabilityLabel, checkoutTimeAvailable, effectiveIsOpen, openRestaurants, restaurantStatus, storeStatus } from './openHours';

it('recommends the same kitchens that can take orders, including a local kitchen open during Friday lunch', () => {
  const at = Date.parse('2026-11-27T11:00:00Z');
  const status = (reason: RestaurantAvailability['reason']): RestaurantAvailability => ({
    reason, isOpen: reason === 'open', evaluatedAt: at, nextOpenAt: null, scheduleConfigured: true,
  });
  const local: Restaurant = { ...RESTAURANTS[0], id: 'local', isOpen: true, isOpen24h: false, cuisines: ['egyptian'], availability: status('open') };
  const paused = { ...local, id: 'paused', isOpen24h: true, availability: status('paused') };
  const outside = { ...local, id: 'outside', availability: status('outside_hours') };
  const unknown = { ...local, id: 'unknown', availability: null };
  const allDay = { ...local, id: 'all-day', isOpen24h: true };
  const kitchens = [local, allDay, paused, outside, unknown];
  expect(openRestaurants(kitchens).map(restaurant => restaurant.id)).toEqual(['local', 'all-day']);
  expect(kitchens.filter(effectiveIsOpen)).toEqual(openRestaurants(kitchens));
  expect(kitchens.map(restaurantStatus)).toEqual(['restaurant.open', 'restaurant.open', 'restaurant.closed',
    'restaurant.closed', 'restaurant.availabilityUnknown']);
  expect(storeStatus([paused, outside])).toBe('restaurant.closed');
  expect(storeStatus([local, allDay])).toBe('restaurant.open');
  for (const sites of [[local, paused], [outside, unknown], []]) expect(storeStatus(sites)).toBe('store.checkAvailability');
});

it('distinguishes unavailable purchasing from a closed restaurant and disallows stale future slots', () => {
  const venue = { ...RESTAURANTS[0], id: '783ea071-1baa-511e-877b-0ab3f66b448b', isOpen: false, availability: undefined };
  expect(availabilityLabel(venue)).toBe('purchase.paused');
  expect(availabilityLabel({ ...venue, id: 'partner' })).toBe('restaurant.closed');
  expect(availabilityLabel({ ...venue, availability: null })).toBe('restaurant.availabilityUnknown');
  const slot = Date.now() + 60_000;
  expect(checkoutTimeAvailable(venue, slot, [slot])).toBe(false);
  expect(checkoutTimeAvailable({ ...venue, isOpen: true }, null, [])).toBe(true);
});

it('keeps menu guides browse-only even with stale hours, a positive refresh or an offered slot', () => {
  const now = Date.parse('2027-01-01T12:00:00Z');
  const slot = now + 3_600_000;
  const open: RestaurantAvailability = { isOpen: true, reason: 'open', scheduleConfigured: true, evaluatedAt: now, nextOpenAt: slot };
  for (const availability of [undefined, null, open, { ...open, isOpen: false, reason: 'paused' as const }]) {
    const guide: Restaurant = { ...RESTAURANTS[0], menuOnly: true, isOpen: true, availability };
    expect(restaurantStatus(guide)).toBe('restaurant.closed');
    expect(availabilityLabel(guide)).toBe('restaurant.closed');
    expect(effectiveIsOpen(guide)).toBe(false);
    expect(openRestaurants([guide])).toEqual([]);
    expect(checkoutTimeAvailable(guide, null, [])).toBe(false);
    expect(checkoutTimeAvailable(guide, slot, [slot])).toBe(false);
  }
});
