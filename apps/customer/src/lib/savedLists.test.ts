import { expect, it, vi } from 'vitest';
import type { MenuItem, Restaurant } from '../data/types';
import { readSavedDishes, readSavedPlaces, type SavedDish } from './savedLists';

const restaurant = (id: string) => ({ id, name: 'Kitchen ' + id, isOpen: true }) as Restaurant;
const meal = (id: string) => ({ id, restaurantId: 'coral', name: id, priceEgp: 45, isAvailable: true }) as MenuItem;
const saved = (id: string): SavedDish => ({ menuItemId: id, restaurantId: 'coral', name: id, description: '', priceEgp: 45,
  image: '', isAvailable: true, restaurantName: 'Kitchen coral', restaurantIsOpen: true, restaurantIsActive: true });

it('keeps readable places and the previous name for a dropped read, without marking the stale venue open', async () => {
  const prior = restaurant('missed');
  const result = await readSavedPlaces(['confirmed', 'missed', 'gone'], [prior, restaurant('removed')], async id => {
    if (id === 'missed') throw new Error('Offline');
    return id === 'gone' ? null : restaurant(id);
  });
  expect(result).toEqual({ rows: [restaurant('confirmed'), { ...prior, availability: null }], failed: true, missing: 1 });
});

it('merges unsynced dishes, skips removed server rows and distinguishes a retired item from a failed read', async () => {
  const itemById = vi.fn(async (id: string) => id === 'retired' ? null : meal(id));
  const result = await readSavedDishes(['guest', 'synced', 'retired'], ['removed'], [],
    async () => [saved('synced'), saved('server-only'), saved('removed')], itemById, async () => restaurant('coral'));
  expect(result.rows.map(row => row.menuItemId)).toEqual(['guest', 'synced', 'server-only']);
  expect(result.failed).toBe(false);
  expect(result.missing).toBe(1);
  expect(itemById.mock.calls.map(([id]) => id)).toEqual(['guest', 'retired']);
});

it('keeps known dishes across a network failure and does not restore a removal from cached data', async () => {
  const result = await readSavedDishes(['saved'], ['removed'], [saved('saved'), saved('removed')],
    async () => { throw new Error('Dropped read'); }, async () => null, async () => null);
  expect(result).toEqual({ rows: [{ ...saved('saved'), restaurantIsOpen: null }], failed: true, missing: 0 });
});

it('deduplicates the server and local lists and never links a dish from another restaurant response', async () => {
  const itemById = vi.fn(async (id: string) => meal(id));
  const result = await readSavedDishes(['guest', 'guest'], [], [], async () => [saved('fish'), saved('fish')],
    itemById, async () => restaurant('different'));
  expect(result).toEqual({ rows: [saved('fish')], failed: true, missing: 0 });
  expect(itemById).toHaveBeenCalledTimes(1);
});

it('offers a retry if the catalogue loaded but current opening hours could not be verified', async () => {
  const place = { ...restaurant('coral'), availability: null };
  const dishes = [{ ...saved('fish'), restaurantIsOpen: null }];
  const placesResult = await readSavedPlaces(['coral'], [], async () => place);
  const dishesResult = await readSavedDishes([], [], [], async () => dishes, async () => null, async () => null);
  expect(placesResult).toEqual({ rows: [place], failed: true, missing: 0 });
  expect(dishesResult).toEqual({ rows: dishes, failed: true, missing: 0 });
});
