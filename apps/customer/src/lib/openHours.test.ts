import { expect, it } from 'vitest';
import { RESTAURANTS } from '../data/mock/restaurants';
import type { Restaurant } from '../data/types';
import { openRestaurants } from './openHours';

it('keeps meal discovery consistent with the restaurant ordering screen through the Friday break', () => {
  const local: Restaurant = { ...RESTAURANTS[0], isOpen: true, isOpen24h: false, cuisines: ['egyptian'] };
  const allDay = { ...local, id: 'all-day', isOpen24h: true };
  const closed = { ...allDay, id: 'closed', isOpen: false };
  const kitchens = [local, allDay, closed];

  expect(openRestaurants(kitchens, new Date(2026, 10, 27, 13))).toEqual([allDay]);
  expect(openRestaurants(kitchens, new Date(2026, 10, 27, 15))).toEqual([local, allDay]);
});
