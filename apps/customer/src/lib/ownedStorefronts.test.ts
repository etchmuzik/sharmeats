import { describe, expect, it } from 'vitest';
import type { Restaurant, Zone } from '../data/types';
import { customerRestaurant, orderRestaurantContact, ownedStoreKey, readStoreRoute, storeListings, storefronts, type Storefront } from './ownedStorefronts';

const areas: Zone[] = ['naama', 'hadaba', 'nabq', 'old_market', 'soho', 'sharks_bay', 'el_salam',
  'mubarak_7', 'el_rowaisat', 'hay_el_nour', 'el_hadaba_residential'];
function branch(key: Storefront, zone: Zone): Restaurant {
  return { id: key + zone, slug: 'sharm-eats-' + key + '-' + zone.replace(/_/g, '-'),
    verticalId: storefronts[key].vertical, isOwnBrand: true, zone, name: key + ' · ' + zone,
    distanceMeters: 500, address: 'Warehouse entrance', deliveryFeeEgp: 25 } as Restaurant;
}

describe('Company storefronts', () => {
  it('shows exactly three brands from all 33 warehouses, independent of order and without losing membership', () => {
    const input = areas.flatMap(zone => [branch('market', zone), branch('groceries', zone), branch('pharmacy', zone)]);
    for (const rows of [input, [...input].reverse()]) {
      const list = storeListings(rows);
      expect(list).toHaveLength(3);
      for (const key of ['market', 'groceries', 'pharmacy'] as const) {
        expect(list).toContainEqual({ kind: 'store', key, ids: rows.filter(r => ownedStoreKey(r) === key).map(r => r.id) });
      }
      expect(storeListings(rows.filter(r => r.verticalId === 'grocery'))).toHaveLength(2);
      expect(storeListings(rows.filter(r => r.verticalId === 'pharmacy'))).toHaveLength(1);
    }
    expect(storeListings([])).toEqual([]);
  });

  it('keeps similarly named partners, other company shops and restaurants distinct and in position', () => {
    const a = branch('market', 'nabq');
    const others: Restaurant[] = [
      { ...a, id: 'partner', isOwnBrand: false }, { ...a, id: 'food', verticalId: 'food' },
      { ...a, id: 'mismatch', zone: 'naama' }, { ...a, id: 'other', slug: a.slug + '-express' },
      { ...a, id: 'independent', isOwnBrand: undefined },
    ];
    expect(storeListings([a, ...others, branch('market', 'naama')])).toEqual([
      { kind: 'store', key: 'market', ids: [a.id, 'marketnaama'] },
      ...others.map(restaurant => ({ kind: 'merchant', restaurant })),
    ]);
    for (const other of others) expect(customerRestaurant(other)).toBe(other);
  });

  it.each([['market', 'Sharm Eats Mart'], ['groceries', 'Sharm Eats Grocery'], ['pharmacy', 'Sharm Eats Pharmacy']] as const)(
    'keeps the %s fulfillment ID and price but removes pickup details', (key, name) => {
      const store = {
        ...branch(key, 'el_hadaba_residential'), lat: 27.91, lng: 34.33,
        phone: '+201000000000', website: 'https://warehouse.invalid',
      };
      const mapped = customerRestaurant(store);
      expect(mapped).toMatchObject({
        id: store.id, name, address: undefined, phone: undefined, website: undefined,
        lat: 27.91, lng: 34.33, distanceMeters: 0, deliveryFeeEgp: 25,
      });
      for (const venue of [store, mapped]) {
        expect(orderRestaurantContact(venue)).toStrictEqual({ id: store.id, name });
      }
      expect(store.address).toBe('Warehouse entrance');
    });

  it('keeps partner calls and map directions even for a matching store slug', () => {
    const partner = {
      ...branch('market', 'nabq'), isOwnBrand: false, name: 'Sharm Eats Mart',
      address: 'Shop 2', phone: '+201000000000', website: 'https://partner.invalid',
    };
    expect(customerRestaurant(partner)).toBe(partner);
    expect(orderRestaurantContact(partner)).toEqual({
      id: partner.id, name: partner.name, phone: partner.phone, address: partner.address,
    });
  });

  it('never substitutes an ineligible store or the other grocery brand', () => {
    const routes = [{ storefront: 'market', restaurant_id: 'nearby-mart' }, { storefront: 'groceries', restaurant_id: 'other-site' }];
    expect(readStoreRoute('groceries', routes)).toBe('other-site');
    expect(readStoreRoute('market', routes)).toBe('nearby-mart');
    expect(readStoreRoute('market', routes.slice(1))).toBeNull();
    expect(readStoreRoute('pharmacy', [])).toBeNull();
    for (const invalid of [null, {}, [null], [...routes, routes[0]], [{ ...routes[0], restaurant_id: '' }],
      [{ ...routes[1], restaurant_id: 'nearby-mart' }, routes[0]], [{ ...routes[0], storefront: 'pharmacy' }]]) {
      expect(() => readStoreRoute('market', invalid)).toThrow();
    }
  });
});
