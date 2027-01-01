import { expect, it } from 'vitest';
import { menuSnapshot } from '../../../../../packages/dashboard-menu/snapshot';

const section = { id: 's1', restaurant_id: 'store', name: 'Shelf', sort_order: 0 };
const item = { ...section, section_id: 's1', id: 'i1', description: '', image: '', price_egp: 50, flags: [], is_available: true };
const next = { ...item, id: 'i2' };
const good = { data: [next], error: null, count: 2 };

it.each([1000, 607, 147])('reads all 1,214 products and paginates sections with a server cap of %i', async cap => {
  const source = {
    menu_sections: Array.from({ length: 1002 }, (_, i) => ({ ...section, id: 's' + String(i).padStart(4, '0') })),
    menu_items: Array.from({ length: 1214 }, (_, i) => ({ ...item, id: 'i' + String(i).padStart(4, '0'), section_id: 's1001' })),
  };
  const snapshot = await menuSnapshot('store', async (table, from, to) => {
    const all = source[table];
    return { data: all.slice(from, Math.min(to + 1, from + cap)), count: all.length, error: null };
  });
  expect(snapshot.sections).toEqual(source.menu_sections);
  expect(snapshot.items).toEqual(source.menu_items);
});

it.each([
  { ...good, error: { message: 'offline' } }, { ...good, data: null }, { ...good, data: [] },
  { ...good, count: null }, { ...good, count: 3 }, { ...good, data: [item] },
  { ...good, data: [{ ...next, id: 'i0' }] }, { ...good, data: [{ ...next, restaurant_id: 'other' }] },
  { ...good, data: [{ ...next, section_id: 'unknown' }] }, { ...good, data: [{ ...next, is_available: null }] },
])('rejects the entire read on a bad later page %#', async bad => {
  await expect(menuSnapshot('store', async (table, from) => {
    if (table === 'menu_sections') return { data: [section], count: 1, error: null };
    return from ? bad : { ...good, data: [item] };
  })).rejects.toThrow();
});
