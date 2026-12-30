import { describe, expect, it } from 'vitest';
import type { Order, Restaurant } from '../data/types';
import { browseChips, browseEmptyState, discover, homeChips, mealPeriod, recentMeals } from './discovery';

it('offers another catalog check when no restaurants loaded, even with search or filters', () => {
  expect(browseEmptyState(0, 0, '')).toBe('noRestaurants');
  expect(browseEmptyState(0, 2, 'pizza')).toBe('noRestaurants');
  expect(browseEmptyState(3, 2, 'pizza')).toBe('filtered');
  expect(browseEmptyState(3, 0, 'بيتزا')).toBe('query');
  expect(browseEmptyState(3, 0, '  ')).toBe('empty');
});

const venue = (id: string, isOpen: boolean, zone = 'naama') => ({ id, zone, isOpen } as Restaurant);
const receipt = (restaurantId: string, id = restaurantId) => ({
  id, restaurantId, status: 'delivered', items: [{}],
} as Order);

describe('Home discovery', () => {
  const origin = { lat: 27.91, lng: 34.33 };

  it('orders open venues by distance from the pin ahead of zone, with closed venues last', () => {
    const close = Object.freeze({ ...venue('near', true, 'hadaba'), ...origin, lat: 27.911,
      distanceMeters: 5000, deliveryFeeEgp: 45 });
    const far = { ...venue('far', true), ...origin, lat: 27.92, distanceMeters: 5 };
    const closed = { ...venue('closed', false), ...origin };
    const here = { ...venue('here', true), ...origin };
    const restaurants = Object.freeze([closed, far, close, venue('no-pin', true), here]);
    const ranked = discover(restaurants, 'naama', origin);
    expect(ranked.map(r => [r.id, r.distanceMeters])).toEqual([
      ['here', 0], ['near', 111], ['far', 1112], ['no-pin', 0], ['closed', 0],
    ]);
    expect(ranked[1].deliveryFeeEgp).toBe(45);
    expect(close.distanceMeters).toBe(5000);
  });

  it('ranks by an approximate origin without showing its distances', () => {
    const near = { ...venue('near', true), ...origin, lat: 27.911, distanceMeters: 900 };
    const far = { ...venue('far', true), ...origin, lat: 27.95, distanceMeters: 100 };
    expect(discover([far, near], undefined, origin, true).map(r => [r.id, r.distanceMeters])).toEqual([
      ['near', 0], ['far', 0],
    ]);
  });

  it('hides catalog distances for missing or invalid pickup pins and retains stable zone ranking', () => {
    const venues = [
      { ...venue('other', true, 'hadaba'), distanceMeters: 110 },
      { ...venue('first', true), ...origin, lat: NaN, distanceMeters: 250 },
      { ...venue('second', true), ...origin, lng: 181, distanceMeters: 150 },
    ];
    expect(discover(venues, 'naama', origin).map(r => [r.id, r.distanceMeters])).toEqual([
      ['first', 0], ['second', 0], ['other', 0],
    ]);
  });

  it.each([null, undefined, { lat: 91, lng: 34 }])('preserves the catalog without a valid origin (%j)', point => {
    const merchant = { ...venue('a', true), ...origin, distanceMeters: 550 };
    expect(discover([merchant], undefined, point)[0]).toBe(merchant);
  });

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
