import { expect, it, vi } from 'vitest';
import { menusRepoSupabase } from './menus';

const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('./client', () => ({ getSupabase: () => ({ from }) }));

it('renders a restored choice immediately even while a legacy catalog row still reports it sold out', async () => {
  const rows = {
    menu_items: { id: 'dish', name: 'Pizza', restaurant_id: 'kitchen', price_egp: 100, flags: [], is_available: false, item_in_stock: true },
    modifiers: [{ id: 'extras', item_id: 'dish', name: 'Extras', required: false, min_select: 0, max_select: 2 }],
    modifier_options: [
      { id: 'a', modifier_id: 'extras', name: 'Cheese', is_available: false, option_in_stock: true },
      { id: 'b', modifier_id: 'extras', name: 'Olives', is_available: false, option_in_stock: false },
    ],
  };
  let optionSelection: string | undefined;
  let dishSelection: string | undefined;
  from.mockImplementation((table: keyof typeof rows) => {
    const result = { data: rows[table], error: null };
    const query = { select: (columns: string) => { if (table === 'modifier_options') optionSelection = columns; if (table === 'menu_items') dishSelection = columns; return query; },
      in: () => query, eq: () => query, order: () => query, range: () => Promise.resolve(result), maybeSingle: () => Promise.resolve(result) };
    return query;
  });
  const item = await menusRepoSupabase.getItem('dish');
  expect(optionSelection).toContain('option_in_stock');
  expect(dishSelection).toContain('item_in_stock');
  expect(item?.isAvailable).toBe(true);
  expect(item?.modifiers[0].options.map(option => [option.id, option.isAvailable])).toEqual([['a', true], ['b', false]]);
});
