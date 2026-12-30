import { describe, expect, it } from 'vitest';
import { DEFAULT_ADDRESSES } from '../mock/user';
import { menusRepo } from './menus';
import { ordersRepo } from './orders';
import { restaurantsRepo } from './restaurants';

describe('mock catalog visibility for public customers', () => {
  it('keeps grocery merchants out of food Browse and featured rails', async () => {
    for (const list of [await restaurantsRepo.list(), await restaurantsRepo.listFeatured()]) {
      expect(list.every(r => r.verticalId === 'food')).toBe(true);
    }
    const stores = await restaurantsRepo.list({ verticalId: 'grocery' });
    expect(stores.map(r => r.id)).toEqual(['r-carrefour-naama']);
    expect(await restaurantsRepo.get(stores[0].id)).toEqual(stores[0]);
  });

  it('keeps grocery items out of food search, budget and dietary filters', async () => {
    expect(await menusRepo.search('لبن', 12)).toEqual([]);
    expect(await menusRepo.searchPriced('لبن', 100, true)).toEqual([]);
    const vegetarianRestaurants = await menusRepo.restaurantIdsForFlags(['vegetarian']);
    expect(vegetarianRestaurants.has('r-carrefour-naama')).toBe(false);
  });

  it('can load grocery items, quote a basket and keep the merchant category on a local order', async () => {
    const [store] = await restaurantsRepo.list({ verticalId: 'grocery' });
    const { items } = await menusRepo.forRestaurant(store.id);
    const milk = items.find(i => i.id === 'i-cn-milk')!;
    expect(milk).toBeDefined();
    expect(await menusRepo.getItem(milk.id)).toEqual(milk);
    const quantity = 3;
    const subtotal = milk.priceEgp * quantity;
    expect(subtotal).toBeGreaterThanOrEqual(store.minOrderEgp);
    const address = DEFAULT_ADDRESSES[0];
    const quote = await ordersRepo.quoteCheckout(store.id, address.id, subtotal, 0);
    const order = await ordersRepo.create({
      restaurantId: store.id, restaurantName: store.name, address,
      payment: { kind: 'cash', label: 'Cash' }, deliveryFeeEgp: quote.deliveryFeeEgp,
      expectedTotalEgp: quote.totalEgp,
      items: [{ lineId: 'milk', itemId: milk.id, restaurantId: store.id, name: milk.name,
        quantity, modifierChoices: [], basePriceEgp: milk.priceEgp, image: milk.image }],
    });
    expect(order.verticalId).toBe('grocery');
    expect(order.totalEgp).toBe(quote.totalEgp);
  });

  it('keeps pharmacy lists and deep links private', async () => {
    expect(await restaurantsRepo.list({ verticalId: 'pharmacy' })).toEqual([]);
    expect(await restaurantsRepo.get('r-ezaby-pharmacy')).toBeNull();
    expect(await menusRepo.forRestaurant('r-ezaby-pharmacy')).toEqual({ sections: [], items: [] });
    expect(await menusRepo.getItem('i-ez-paracetamol')).toBeNull();
    expect(await restaurantsRepo.reviews('r-ezaby-pharmacy')).toEqual([]);
  });

  it('matches the live adapter contract for an empty flag selection', async () => {
    expect(await menusRepo.restaurantIdsForFlags([])).toEqual(new Set());
  });
});
