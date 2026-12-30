import assert from 'node:assert/strict';
import test from 'node:test';
import { allRestaurantsClosed } from '../src/lib/restaurantStatus.ts';

const restaurants = [{ id: 'a' }, { id: 'b' }];
const closed = [
  { restaurant_id: 'b', is_open: false, reason: 'outside_hours' },
  { restaurant_id: 'a', is_open: false, reason: 'paused' },
];

async function check({ data = restaurants, count = data?.length, error, hours = closed, hoursError } = {}) {
  const signal = new AbortController().signal;
  const client = {
    from(name) { assert.equal(name, 'restaurants'); return this; },
    select(fields, opts) { assert.equal(fields, 'id'); assert.equal(opts.count, 'exact'); return this; },
    eq(key, value) { assert.equal(value, { vertical_id: 'food', is_active: true }[key]); return this; },
    limit(n) { assert.equal(n, 100); return this; },
    abortSignal(s) { assert.equal(s, signal); return { data, count, error }; },
    rpc(name, args, opts) {
      assert.equal(name, 'get_restaurant_availability');
      assert.deepEqual(args.p_restaurant_ids, ['a', 'b']);
      assert.equal(opts.get, true);
      return { abortSignal(s) { assert.equal(s, signal); return { data: hours, error: hoursError }; } };
    },
  };
  return allRestaurantsClosed(client, signal);
}

test('an empty public catalog cannot prove that restaurants are closed', async () => {
  assert.equal(await check({ data: [], count: 0 }), false);
});

test('confirms closure only when every visible restaurant is closed', async () => {
  assert.equal(await check(), true);
  assert.equal(await check({ hours: [{ ...closed[0], reason: 'manual_closed' }, closed[1]] }), true);
});

test('an open restaurant never implies an order can be placed', async () => {
  assert.equal(await check({ hours: [{ ...closed[0], is_open: true, reason: 'open' }, closed[1]] }), false);
});

test('failed, truncated, repeated or inconsistent results stay neutral', async () => {
  for (const input of [
    { error: 'offline' }, { data: null }, { data: [], count: null }, { count: 101 },
    { data: [restaurants[0], restaurants[0]] }, { data: [null] },
    { hoursError: 'timeout' }, { hours: null }, { hours: [closed[0]] },
    { hours: [closed[0], closed[0]] }, { hours: [null, closed[0]] },
    { hours: [{ ...closed[0], reason: 'open' }, closed[1]] },
    { hours: [{ ...closed[0], restaurant_id: 'different' }, closed[1]] },
  ]) assert.equal(await check(input), false);
});
