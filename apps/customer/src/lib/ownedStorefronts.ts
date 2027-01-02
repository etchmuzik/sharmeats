import type { Restaurant } from '../data/types';

export const storefronts = {
  market: { name: 'Sharm Eats Mart', vertical: 'grocery', icon: 'openStore' },
  groceries: { name: 'Sharm Eats Grocery', vertical: 'grocery', icon: 'basket' },
  pharmacy: { name: 'Sharm Eats Pharmacy', vertical: 'pharmacy', icon: 'pill' },
} as const;
export type Storefront = keyof typeof storefronts;
const keys = Object.keys(storefronts) as Storefront[];

/** Keep in sync with 338. Neither a shared name nor a category establishes ownership. */
export function ownedStoreKey(r: Restaurant): Storefront | undefined {
  if (!r.isOwnBrand || !r.zone) return;
  return keys.find(k => storefronts[k].vertical === r.verticalId &&
    r.slug === 'sharm-eats-' + k + '-' + r.zone.replace(/_/g, '-'));
}

export function customerRestaurant(r: Restaurant): Restaurant {
  const key = ownedStoreKey(r);
  // Keep the fulfillment ID and GPS for routing and distance ranking. Pickup
  // contact details aren't public contact channels for delivery-only shops.
  return key ? {
    ...r, name: storefronts[key].name, distanceMeters: 0,
    phone: undefined, address: undefined, website: undefined,
  } : r;
}

export type OrderRestaurantContact = Pick<Restaurant, 'id' | 'name' | 'phone' | 'address'>;

/** Even an unfiltered venue should only offer in-app order chat for our stores. */
export function orderRestaurantContact(r: Restaurant): OrderRestaurantContact {
  const key = ownedStoreKey(r);
  if (key) return { id: r.id, name: storefronts[key].name };
  return { id: r.id, name: r.name, phone: r.phone, address: r.address };
}

export type Listing = { kind: 'merchant'; restaurant: Restaurant }
  | { kind: 'store'; key: Storefront; ids: string[] };

/** Preserve list order, including every independent shop and food branch. */
export function storeListings(rows: readonly Restaurant[]): Listing[] {
  const result: Listing[] = [];
  const groups = new Map<Storefront, string[]>();
  for (const r of rows) {
    const key = ownedStoreKey(r);
    if (!key) {
      result.push({ kind: 'merchant', restaurant: r });
      continue;
    }
    const ids = groups.get(key);
    if (ids) ids.push(r.id);
    else {
      const members = [r.id];
      groups.set(key, members);
      result.push({ kind: 'store', key, ids: members });
    }
  }
  return result;
}

/** The database decides which site can serve this pin, never the display order. */
export function readStoreRoute(key: Storefront, rows: unknown): string | null {
  if (!Array.isArray(rows)) throw new Error('Invalid storefront response');
  const seen = new Set<string>();
  const ids = new Set<string>();
  let target: string | null = null;
  for (const row of rows) {
    const other = keys.find(k => k === row?.storefront);
    if (!other || storefronts[other].vertical !== storefronts[key].vertical ||
        seen.has(other) || typeof row.restaurant_id !== 'string' || !row.restaurant_id.trim() ||
        ids.has(row.restaurant_id)) throw new Error('Invalid storefront route');
    seen.add(other);
    ids.add(row.restaurant_id);
    if (other === key) target = row.restaurant_id;
  }
  return target;
}
