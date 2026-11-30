import { expect, it } from 'vitest';
import { RESTAURANTS } from '../data/mock/restaurants';
import type { Restaurant, RestaurantAvailability } from '../data/types';
import { effectiveIsOpen, openRestaurants } from './openHours';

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
});
