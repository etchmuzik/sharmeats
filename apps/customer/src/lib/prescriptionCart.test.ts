import { describe, expect, it, vi } from 'vitest';
import type { CartItem, MenuItem, ServerCart } from '../data/types';
import { restoreServerCart } from './cartRestore';
import { isItemOrderable } from './menuStockRefresh';
import { prepareReorder } from './prepareCart';

vi.mock('../data', () => ({
  isBackendLive: true,
  db: {
    restaurants: { get: async () => ({ id: 'shop', name: 'Local pharmacy' }) },
    menus: { forRestaurant: async () => ({ items: menu }) },
    orders: { prepareCart: async () => { throw new Error('network timeout'); } },
  },
}));

function product(id: string, requiresPrescription: boolean): MenuItem {
  return {
    id, restaurantId: 'shop', sectionId: 'products', name: id, description: '', image: '',
    flags: [], modifiers: [], priceEgp: 40, isAvailable: true, requiresPrescription,
  };
}
const menu = [product('medicine', true), product('sunscreen', false)];
const past: CartItem[] = menu.map(({ id, restaurantId, name, image, priceEgp }) => ({
  lineId: id, itemId: id, restaurantId, name, image, quantity: 2, basePriceEgp: priceEgp,
  modifierChoices: [], notes: 'Keep packaging',
}));

describe('prescription products remain visible but cannot be ordered', () => {
  it('rechecks eligibility even when an in-stock product changes without a price change', () => {
    const item = product('medicine', false);
    expect(isItemOrderable(item)).toBe(true);
    expect(isItemOrderable({ ...item, requiresPrescription: true })).toBe(false);
    expect(isItemOrderable({ isAvailable: true })).toBe(true);
    expect(isItemOrderable({ isAvailable: false })).toBe(false);
  });

  it('reports an unavailable line when all repeat-order products now require prescriptions', async () => {
    const result = await prepareReorder('shop', past.slice(0, 1), async () => menu);
    expect(result).toMatchObject({
      source: 'client', allGone: true, lines: [],
      changes: [{ itemId: 'medicine', kind: 'unavailable' }],
    });
  });

  it('preserves the ordinary line and its quantity and notes in a mixed reorder', async () => {
    const result = await prepareReorder('shop', past, async () => menu);
    expect(result.lines).toEqual([past[1]]);
    expect(result.allGone).toBe(false);
    expect(result.changes).toEqual([{ kind: 'unavailable', itemId: 'medicine', name: 'medicine' }]);
  });

  it.each([1, 2])('checks current prescription flags when restoring %i saved lines', async count => {
    const cart: ServerCart = {
      restaurantId: 'shop', version: 1, updatedAt: '2026-12-29T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z',
      lines: past.slice(0, count).map(({ itemId, quantity, notes }) => ({ itemId, quantity, notes, modifierOptionIds: [] })),
    };
    const restored = await restoreServerCart(cart);
    expect(restored.changed).toBe(true);
    expect(restored.droppedCount).toBe(1);
    expect(restored.lines.map(line => line.itemId)).toEqual(count === 2 ? ['sunscreen'] : []);
    if (count === 2) expect(restored.lines[0]).toMatchObject({ quantity: 2, notes: 'Keep packaging', basePriceEgp: 40 });
  });
});
