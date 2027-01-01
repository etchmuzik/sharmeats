import { beforeEach, expect, it, vi } from 'vitest';
import { restaurantsRepoSupabase as restaurants } from './restaurants';
import { menusRepoSupabase as menus } from './menus';
import { effectiveIsOpen, checkoutTimeAvailable } from '../../lib/openHours';

const state = vi.hoisted(() => ({
  guide: {
    id: 'one', name: 'Al Mayass', slug: 'al-mayass', zone: 'nabq', cuisines: ['egyptian'],
    cuisine_label: 'Lebanese', logo: 'https://media.invalid/logo', cover_image: 'https://media.invalid/cover',
    is_open: true, phone: 'never-public', promo: 'not-a-promotion', description: 'private',
  },
  active: false, failed: false, calls: [] as string[],
}));
vi.mock('./client', () => ({
  getSupabase: () => ({
    from: (table: string) => {
      const rows = table === 'restaurants' && state.active ? [state.guide] : [];
      const builder = {
        select: () => builder, eq: () => builder, order: () => builder, contains: () => builder,
        ilike: () => builder, range: () => builder, overrideTypes: () => builder,
        maybeSingle: async () => ({ data: rows[0] ?? null }),
        then: (done: (result: unknown) => void) => done({ data: rows }),
      };
      return builder;
    },
    rpc: (name: string, args?: { p_restaurant_id: string }) => {
      state.calls.push(name);
      if (name === 'list_menu_guides') return {
        abortSignal: async () => state.failed ? { error: new Error('offline') } : { data: [state.guide] },
      };
      if (name === 'menu_guide_items') {
        const item = { restaurant_id: 'one', section_id: 's', section: 'Meals', name: 'Kofta', price_egp: 250, is_available: true };
        return { data: args?.p_restaurant_id !== 'one' ? [] : [
          { ...item, id: 'a' }, { ...item, id: 'b', name: 'Kebab' },
          { ...item, id: 'x', restaurant_id: 'different' }, { ...item, id: 'y', price_egp: 0 },
        ] };
      }
      return { data: [] };
    },
  }),
}));

beforeEach(() => { state.active = false; state.failed = false; state.calls = []; });

it('displays the editorial identity and never takes merchant terms or availability from a guide', async () => {
  const [venue] = await restaurants.list({ cuisine: 'egyptian', query: 'Mayass' });
  expect(venue).toMatchObject({
    id: 'one', name: 'Al Mayass', zone: 'nabq', verticalId: 'food', menuOnly: true, isOpen: false,
    logo: state.guide.logo, availability: { isOpen: false, reason: 'paused' },
    acceptsCash: false, description: '', phone: undefined, promo: undefined,
  });
  expect(effectiveIsOpen(venue)).toBe(false);
  expect(checkoutTimeAvailable(venue, null, [])).toBe(false);
  expect(await restaurants.get('one')).toMatchObject({ id: 'one', menuOnly: true });
  expect(await restaurants.getBySlug('al-mayass')).toMatchObject({ id: 'one', menuOnly: true });
  expect(await restaurants.get('absent')).toBeNull();
  expect(await restaurants.list({ cuisine: 'sushi' })).toEqual([]);
  expect(await restaurants.list({ query: 'other' })).toEqual([]);
});
it('reads only published guide rows for the requested venue as non-orderable items', async () => {
  const result = await menus.forRestaurant('one');
  expect(result.sections).toEqual([{ id: 's', name: 'Meals' }]);
  expect(result.items.map(i => [i.id, i.name, i.priceEgp, i.isAvailable])).toEqual([
    ['a', 'Kofta', 250, false], ['b', 'Kebab', 250, false],
  ]);
  expect(await menus.getItem('a')).toBeNull();
  expect(await menus.forRestaurant('two')).toEqual({ sections: [], items: [] });
});
it('keeps guides out of other verticals, paid placements and featured results', async () => {
  expect(await restaurants.list({ verticalId: 'pharmacy' })).toEqual([]);
  expect(await restaurants.listFeatured()).toEqual([]);
  expect(state.calls).not.toContain('list_menu_guides');
});
it('keeps a single active branch even if a guide read overlaps activation or goes offline', async () => {
  state.active = true;
  for (const failed of [false, true]) {
    state.failed = failed;
    const rows = await restaurants.list();
    expect(rows.map(r => r.id)).toEqual(['one']);
    expect(rows[0].menuOnly).toBeUndefined();
    expect((await restaurants.get('one'))?.menuOnly).toBeUndefined();
  }
});
