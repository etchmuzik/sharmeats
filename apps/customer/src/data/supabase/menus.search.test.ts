import { beforeEach, describe, expect, it, vi } from 'vitest';

let rpcRows: unknown[] = [];
let rpcPages: unknown[][] = [];
let hydratedRows: unknown[] = [];
let pricedPages: unknown[][] = [];
const ranges: number[][] = [];
const priceChecks: [string, number][] = [];
let flagPages: unknown[][] = [];
const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
const inCalls: { column: string; values: string[] }[] = [];
const gtCalls: { column: string; value: string }[] = [];
const limitCalls: number[] = [];
const equalityFilters: [string, unknown][] = [];

vi.mock('./client', () => ({
  getSupabase: () => ({
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return Promise.resolve({ data: rpcPages[rpcCalls.length - 1] ?? rpcRows, error: null });
    },
    from: () => {
      const builder = {
        select: () => builder,
        eq: (key: string, value: unknown) => { equalityFilters.push([key, value]); return builder; },
        contains: () => builder,
        ilike: () => builder,
        lt: (column: string, amount: number) => { priceChecks.push([column + '.lt', amount]); return builder; },
        lte: (column: string, amount: number) => { priceChecks.push([column + '.lte', amount]); return builder; },
        range: (from: number, to: number) => {
          ranges.push([from, to]);
          return Promise.resolve({ data: pricedPages[ranges.length - 1] ?? [], error: null });
        },
        order: () => builder,
        gt: (column: string, value: string) => {
          gtCalls.push({ column, value });
          return builder;
        },
        limit: (limit: number) => {
          limitCalls.push(limit);
          return Promise.resolve({
            data: flagPages[limitCalls.length - 1] ?? [],
            error: null,
          });
        },
        in: (column: string, values: string[]) => {
          inCalls.push({ column, values });
          return Promise.resolve({ data: hydratedRows, error: null });
        },
      };
      return builder;
    },
  }),
}));

import { menusRepoSupabase } from './menus';

const row = (id: string, restaurantId: string) => ({
  id,
  restaurant_id: restaurantId,
  section_id: 'section',
  name: `Item ${id}`,
  description: '',
  price_egp: 100,
  image: '',
  flags: [],
  is_available: true,
});

beforeEach(() => {
  rpcRows = [];
  rpcPages = [];
  pricedPages = [];
  ranges.length = 0;
  priceChecks.length = 0;
  hydratedRows = [];
  flagPages = [];
  rpcCalls.length = 0;
  inCalls.length = 0;
  gtCalls.length = 0;
  limitCalls.length = 0;
  equalityFilters.length = 0;
});

describe('menusRepoSupabase.search', () => {
  it('uses search_catalog, keeps text literal, hydrates only visible IDs, and restores order', async () => {
    rpcRows = [{ item_id: 'b' }, { item_id: 'a' }];
    hydratedRows = [row('a', 'r-a'), row('b', 'r-b')];

    const result = await menusRepoSupabase.search('50%_*off', 12);

    expect(rpcCalls).toEqual([
      {
        name: 'search_catalog',
        args: expect.objectContaining({ p_query: String.raw`50\%\_\*off`, p_limit: 12 }),
      },
    ]);
    expect(inCalls).toEqual([{ column: 'id', values: ['b', 'a'] }]);
    expect(result.map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('finds an eligible 13th result after 12 filtered, sold-out or mismatched dishes, even with tied names', async () => {
    const first = Array.from({ length: 12 }, (_, i) => ({
      name: 'بيتزا', item_id: 'dish-' + i, restaurant_id: i < 10 ? 'closed' : 'open',
    }));
    rpcPages = [first, [{ name: 'بيتزا', item_id: 'dish-12', restaurant_id: 'open' }]];
    hydratedRows = [
      { ...row('dish-10', 'open'), item_in_stock: false, flags: ['vegetarian', 'glutenfree'] },
      { ...row('dish-11', 'open'), flags: ['vegetarian'] },
      { ...row('dish-12', 'open'), flags: ['vegetarian', 'glutenfree'] },
    ];
    const matches = await menusRepoSupabase.search('بيتزا', 12, {
      restaurantIds: new Set(['open']), flags: ['vegetarian', 'glutenfree'],
    });
    expect(matches.map(item => item.id)).toEqual(['dish-12']);
    expect(rpcCalls).toHaveLength(2);
    expect(rpcCalls[1].args).toMatchObject({ p_after_name: 'بيتزا', p_after_id: 'dish-11', p_vertical: 'food' });
    expect(inCalls.map(call => call.values)).toEqual([['dish-10', 'dish-11'], ['dish-12']]);
  });

  it('includes the extra dish required by the Browse More button, preserving the first twelve', async () => {
    const dishes = Array.from({ length: 13 }, (_, index) => row(String(index), 'kitchen'));
    rpcRows = dishes.map(d => ({ item_id: d.id, restaurant_id: d.restaurant_id, name: d.name }));
    hydratedRows = [...dishes].reverse();
    const result = await menusRepoSupabase.search('pizza', 13);
    expect(result.map(d => d.id)).toEqual(dishes.map(d => d.id));
    expect(rpcCalls).toHaveLength(1);
  });

  it('stops before hydration if a newer search supersedes the response', async () => {
    rpcRows = [{ item_id: 'a', restaurant_id: 'kitchen', name: 'Fish' }];
    const result = await menusRepoSupabase.search('fish', 12, { flags: [], cancelled: () => rpcCalls.length > 0 });
    expect(result).toEqual([]);
    expect(inCalls).toEqual([]);
  });

  it('skips network scans when no venue qualifies', async () => {
    const filter = { flags: [], restaurantIds: new Set<string>() };
    await expect(menusRepoSupabase.search('fish', 12, filter)).resolves.toEqual([]);
    await expect(menusRepoSupabase.searchPriced('', 200, false, filter)).resolves.toEqual([]);
    expect(rpcCalls).toEqual([]);
    expect(ranges).toEqual([]);
  });

  it.each([false, true])('pages priced meals by eligible rows with inclusive=%s', async inclusive => {
    pricedPages = [
      Array.from({ length: 12 }, (_, index) => row(String(index), 'closed')),
      [row('13', 'open')],
    ];
    const dishes = await menusRepoSupabase.searchPriced('pizza', 200, inclusive,
      { flags: [], restaurantIds: new Set(['open']) }, 12);
    expect(dishes.map(d => d.id)).toEqual(['13']);
    expect(ranges).toEqual([[0, 11], [12, 23]]);
    expect(priceChecks).toEqual(Array(2).fill([inclusive ? 'price_egp.lte' : 'price_egp.lt', 200]));
  });

  it('drops sold-out items so Browse matches the mock and forRestaurant contract', async () => {
    // search_catalog returns is_available for the caller to act on rather than
    // filtering server-side (mig 188), so the repository owns the 86 filter.
    rpcRows = [{ item_id: 'a' }, { item_id: 'b' }];
    hydratedRows = [
      row('a', 'r-a'),
      { ...row('b', 'r-b'), is_available: false },
    ];

    const result = await menusRepoSupabase.search('kosh', 12);

    expect(result.map((item) => item.id)).toEqual(['a']);
  });
});

describe('menusRepoSupabase.restaurantIdsForFlags', () => {
  it('uses an ID keyset until an empty page, independent of response cap', async () => {
    flagPages = [
      [
        { id: 'item-a', restaurant_id: 'r-1' },
        { id: 'item-b', restaurant_id: 'r-2' },
      ],
      [{ id: 'item-c', restaurant_id: 'r-3' }],
      [],
    ];

    const ids = await menusRepoSupabase.restaurantIdsForFlags([
      'vegetarian',
      'glutenfree',
    ]);

    expect(equalityFilters.filter(([key]) => key === 'restaurants.vertical_id')).toEqual([
      ['restaurants.vertical_id', 'food'], ['restaurants.vertical_id', 'food'], ['restaurants.vertical_id', 'food'],
    ]);
    expect(limitCalls).toEqual([250, 250, 250]);
    expect(gtCalls).toEqual([
      { column: 'id', value: 'item-b' },
      { column: 'id', value: 'item-c' },
    ]);
    expect([...ids]).toEqual(['r-1', 'r-2', 'r-3']);
  });
});
