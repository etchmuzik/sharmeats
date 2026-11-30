import type { MenuItem, Restaurant, SavedItem } from '../data/types';

export type SavedDish = Omit<SavedItem, 'savedAt'>;
export interface SavedList<T> {
  rows: T[];
  failed: boolean;
  missing: number;
}

export async function readSavedPlaces(
  ids: readonly string[],
  previous: Restaurant[],
  get: (id: string) => Promise<Restaurant | null>,
): Promise<SavedList<Restaurant>> {
  const records = await Promise.allSettled(ids.map(async id => {
    const place = await get(id);
    if (place && place.id !== id) throw new Error('Unexpected saved restaurant');
    return place;
  }));
  const known = new Map(previous.map(restaurant => [restaurant.id, restaurant]));
  const rows: Restaurant[] = [];
  let failed = false;
  let missing = 0;
  records.forEach((result, index) => {
    if (result.status === 'rejected') {
      failed = true;
      const prior = known.get(ids[index]);
      if (prior) rows.push({ ...prior, availability: null });
    } else if (result.value) {
      rows.push(result.value);
      if (result.value.availability === null) failed = true;
    } else {
      missing++;
    }
  });
  return { rows, failed, missing };
}

export async function readSavedDishes(
  localIds: readonly string[],
  removed: readonly string[],
  previous: SavedDish[],
  list: () => Promise<SavedDish[]>,
  itemById: (id: string) => Promise<MenuItem | null>,
  venueById: (id: string) => Promise<Restaurant | null>,
): Promise<SavedList<SavedDish>> {
  const excluded = new Set(removed);
  let failed = false;
  let saved: SavedDish[];
  try {
    saved = await list();
  } catch {
    failed = true;
    saved = previous.map(row => ({ ...row, restaurantIsOpen: null }));
  }
  const rows = new Map<string, SavedDish>();
  for (const row of saved) {
    if (!excluded.has(row.menuItemId)) rows.set(row.menuItemId, row);
  }
  const localOnly = [...new Set(localIds)].filter(id => !rows.has(id) && !excluded.has(id));
  const local = await Promise.allSettled(localOnly.map(async id => {
    const item = await itemById(id);
    if (!item) return null;
    if (item.id !== id) throw new Error('Unexpected saved dish');
    const venue = await venueById(item.restaurantId);
    if (!venue) return null;
    if (venue.id !== item.restaurantId) throw new Error('Unexpected restaurant for saved dish');
    return {
      menuItemId: item.id, restaurantId: venue.id, name: item.name, description: item.description,
      priceEgp: item.priceEgp, image: item.image, isAvailable: item.isAvailable, restaurantName: venue.name,
      restaurantIsActive: true, restaurantIsOpen: venue.availability === undefined ? venue.isOpen : venue.availability?.isOpen ?? null,
    };
  }));
  let missing = 0;
  const localRows: SavedDish[] = [];
  local.forEach((result, index) => {
    if (result.status === 'rejected') {
      failed = true;
      const prior = previous.find(row => row.menuItemId === localOnly[index]);
      if (prior) localRows.push({ ...prior, restaurantIsOpen: null });
    } else if (result.value) {
      localRows.push(result.value);
    } else {
      missing++;
    }
  });
  const combined = [...localRows, ...rows.values()];
  if (combined.some(row => row.restaurantIsActive && row.restaurantIsOpen === null)) failed = true;
  return { rows: combined, failed, missing };
}
