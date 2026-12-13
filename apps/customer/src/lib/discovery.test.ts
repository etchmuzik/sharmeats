import { describe, expect, it } from 'vitest';
import type { Order, Restaurant } from '../data/types';
import { browseChips, discover, homeChips, mealPeriod, recentMeals } from './discovery';

const venue = (id: string, isOpen: boolean, zone = 'naama') => ({ id, zone, isOpen } as Restaurant);
const receipt = (restaurantId: string, id = restaurantId) => ({
  id, restaurantId, status: 'delivered', items: [{}],
} as Order);

describe('Home discovery', () => {
  it('ranks open kitchens before hotel zone and uses the merchant order for ties', () => {
    const restaurants = [venue('closed', false), venue('further', true, 'other'),
      venue('first', true), venue('second', true),
      { ...venue('unverified', true), availability: null }];
    const original = restaurants.map(r => r.id);
    expect(discover(restaurants, 'naama').map(r => r.id)).toEqual(['first', 'second', 'further', 'closed', 'unverified']);
    expect(discover(restaurants).map(r => r.id)).toEqual(['further', 'first', 'second', 'closed', 'unverified']);
    expect(restaurants.map(r => r.id)).toEqual(original);
  });

  it('offers the latest delivered meal for up to three distinct visible, open kitchens', () => {
    const restaurants = ['a', 'b', 'c', 'd'].map(id => venue(id, true));
    restaurants.push(venue('closed', false), { ...venue('unknown', true), availability: null });
    const history: Order[] = [
      receipt('closed'), receipt('unknown'), receipt('hidden'),
      { ...receipt('a', 'cancelled'), status: 'cancelled' }, { ...receipt('b', 'empty'), items: [] },
      receipt('a', 'newest'), receipt('a', 'older'), receipt('c'), receipt('b'), receipt('d'),
    ];
    expect(recentMeals(history, restaurants).map(o => o.id)).toEqual(['newest', 'c', 'b']);
    expect(recentMeals([], restaurants)).toEqual([]);
  });

  it.each([
    ['02:59', 'late_night', 'pizza'], ['03:00', 'morning', 'breakfast'],
    ['09:00', 'lunch', 'burgers'], ['14:00', 'evening', 'burgers'], ['20:00', 'late_night', 'pizza'],
  ])('uses winter Cairo time at %s UTC', (time, period, first) => {
    const actual = mealPeriod(new Date('2026-12-13T' + time + ':00Z'));
    expect(actual).toBe(period);
    expect(homeChips(actual)[0]).toBe(first);
    expect(new Set(homeChips(actual)).size).toBe(homeChips(actual).length);
  });

  it('pins the incoming cuisine beside All and never injects invalid route values', () => {
    const choices = ['all', 'breakfast', 'egyptian', 'pizza'] as const;
    expect(browseChips(choices, 'pizza')).toEqual(['all', 'pizza', 'breakfast', 'egyptian']);
    expect(browseChips(choices, 'other')).toEqual(choices);
    expect(browseChips(choices, 'all')).toEqual(choices);
    expect(browseChips(choices)).toEqual(choices);
  });
});
