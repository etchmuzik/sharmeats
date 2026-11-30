import { beforeEach, expect, it, vi } from 'vitest';
import { availabilityLabel, cairoTime, checkoutTimeAvailable, confirmedDeliveryTime, deliveryTimeLabels, emptyDeliverySlotsLabel, effectiveIsOpen, upcomingSlots } from '../../lib/openHours';
import { PUBLIC_RESTAURANTS } from '../mock/restaurants';
import { availabilitySlots, checkoutDeliverySlots, withAvailability } from './availability';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ getSupabase: () => ({ rpc }) }));

const friday = Date.parse('2026-11-27T10:00:00Z');
function hours(id: string, reason = 'open', time = friday) {
  return {
    restaurant_id: id, is_open: reason === 'open', reason, next_open_at: null,
    evaluated_at: new Date(time).toISOString(), timezone: 'Africa/Cairo', schedule_configured: true,
  };
}
beforeEach(() => rpc.mockReset());

it('uses the server decision even at Friday lunch and makes no open/closed claim when the lookup is unavailable', async () => {
  const restaurant = { ...PUBLIC_RESTAURANTS[0], isOpen: false };
  rpc.mockResolvedValueOnce({ data: [hours(restaurant.id)], error: null }).mockResolvedValueOnce({ error: 'offline' });
  const [open] = await withAvailability([restaurant]);
  expect(effectiveIsOpen(open)).toBe(true);
  expect(rpc).toHaveBeenCalledWith('get_restaurant_availability', { p_restaurant_ids: [restaurant.id] });
  const [unknown] = await withAvailability([{ ...restaurant, isOpen: true }]);
  expect(unknown.id).toBe(restaurant.id);
  expect(effectiveIsOpen(unknown)).toBe(false);
  expect(availabilityLabel(unknown)).toBe('restaurant.availabilityUnknown');
  expect(effectiveIsOpen({ ...restaurant, isOpen: true })).toBe(true);
});

it('keeps the full catalog through a failed batch without trusting inconsistent or unrequested rows', async () => {
  const restaurants = Array.from({ length: 205 }, (_, n) => ({ ...PUBLIC_RESTAURANTS[0], id: String(n), isOpen: true }));
  rpc.mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ data: [hours('0'), hours('110', 'paused'), { ...hours('111'), is_open: false }, { ...hours('112'), timezone: 'UTC' }] })
    .mockResolvedValueOnce({ data: [hours('204', 'outside_hours')] });
  const out = await withAvailability(restaurants);
  expect(rpc.mock.calls.map(([, params]) => params.p_restaurant_ids.length)).toEqual([100, 100, 5]);
  expect(out.map(r => r.id)).toEqual(restaurants.map(r => r.id));
  expect([out[0], out[111], out[112]].map(availabilityLabel)).toEqual(Array(3).fill('restaurant.availabilityUnknown'));
  expect(availabilityLabel(out[110])).toBe('restaurant.ordersPaused');
  expect(availabilityLabel(out[204])).toBe('restaurant.closed');
});

it('matches only validated slots for this restaurant by instant across different timestamp offsets', async () => {
  const [a,b,c] = upcomingSlots(friday);
  expect(a - friday).toBe(30 * 60_000);
  expect(cairoTime(friday, 'en')).toMatch(/12:00/);
  rpc.mockResolvedValueOnce({ data: [
    hours('wrong', 'open', c), hours('r', 'paused', b),
    { ...hours('r'), evaluated_at: '2026-11-27T12:30:00+02:00' },
    { ...hours('r', 'open', c), next_open_at: 1 }, hours('r', 'open', c + 1),
  ] });
  const result = await availabilitySlots('r', [b, a, c, a]);
  expect(rpc).toHaveBeenCalledWith('get_restaurant_availability_slots', {
    p_restaurant_id: 'r', p_times: [a, b, c].map(t => new Date(t).toISOString()),
  });
  expect(result.map(x => [x.evaluatedAt, x.isOpen])).toEqual([[a,true],[b,false]]);
  await expect(availabilitySlots('r', Array.from({ length: 17 }, (_,i) => i))).rejects.toThrow();
  await expect(availabilitySlots('r', [])).resolves.toEqual([]);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it('labels each repeated Cairo hour distinctly when the DST clock moves back', () => {
  const first = Date.parse('2026-10-29T20:30:00Z');
  const second = first + 60 * 60_000;
  for (const locale of ['en', 'ar'] as const) {
    expect(cairoTime(first, locale, true)).toBe(cairoTime(second, locale, true));
    const labels = deliveryTimeLabels([first, second], locale);
    expect(labels.get(first)).not.toBe(labels.get(second));
    expect(confirmedDeliveryTime(first, locale)).toBe(labels.get(first));
    expect(confirmedDeliveryTime(second, locale)).toBe(labels.get(second));
  }
});

it('retires a previous selection when the restaurant disappears or the database clock passes the slot', async () => {
  const base = PUBLIC_RESTAURANTS[0];
  const time = upcomingSlots(friday)[0];
  rpc.mockResolvedValueOnce({ data: [hours(base.id, 'paused', friday)] })
    .mockResolvedValueOnce({ data: [hours(base.id, 'open', time)] });
  const [paused] = await withAvailability([base]);
  expect(checkoutTimeAvailable(paused, null, [time])).toBe(false);
  expect(checkoutTimeAvailable(paused, time, [time])).toBe(true);
  expect(checkoutTimeAvailable(null, time, [time])).toBe(false);
  expect(checkoutTimeAvailable({ ...base, availability: null }, time, [time])).toBe(false);
  const [afterSlot] = await withAvailability([base]);
  expect(checkoutTimeAvailable(afterSlot, time, [time])).toBe(false);
  expect(checkoutTimeAvailable(afterSlot, null, [])).toBe(true);
});

it('quotes a selected address and accepts only requested delivery times with a coherent kitchen and pickup window', async () => {
  const [early, good, other, invalid] = upcomingSlots(friday);
  const iso = (value: number) => new Date(value).toISOString();
  const open = { delivery_at: iso(good), available: true, reason: 'open',
    prep_start_at: iso(good - 30 * 60_000), pickup_at: iso(good - 5 * 60_000) };
  const closed = { delivery_at: iso(early), available: false, reason: 'paused', prep_start_at: null, pickup_at: null };
  rpc.mockResolvedValueOnce({ data: [open, closed, { ...open, delivery_at: iso(other) },
    { ...open, delivery_at: iso(invalid), prep_start_at: iso(invalid + 60_000) },
    { ...open, delivery_at: iso(invalid), reason: 'route_unverified' }] });
  const result = await checkoutDeliverySlots('venue', 'chosen-address', [good, early, invalid, good]);
  expect(rpc).toHaveBeenCalledWith('get_checkout_delivery_slots', { p_restaurant_id: 'venue', p_address_id: 'chosen-address',
    p_times: [good, early, invalid].map(iso) });
  expect(result).toEqual([
    { deliveryAt: good, available: true, reason: 'open', prepStartAt: good - 30 * 60_000, pickupAt: good - 5 * 60_000 },
    { deliveryAt: early, available: false, reason: 'paused', prepStartAt: null, pickupAt: null },
  ]);
  await expect(checkoutDeliverySlots('venue', '', [good])).rejects.toThrow();
  await expect(checkoutDeliverySlots('venue', 'a', Array.from({length: 17}, (_, i) => i))).rejects.toThrow();
  rpc.mockRejectedValueOnce(new Error('ADDRESS_NOT_FOUND'));
  await expect(checkoutDeliverySlots('venue', 'removed-address', [good])).rejects.toThrow('ADDRESS_NOT_FOUND');
});

it('distinguishes missing route information, unavailable hours and a failed estimate', () => {
  const row = { deliveryAt: friday, prepStartAt: null, pickupAt: null, available: false, reason: 'route_unverified' } as const;
  expect(emptyDeliverySlotsLabel(true, true, [row])).toBe('checkout.slotRouteUnverified');
  expect(emptyDeliverySlotsLabel(true, true, [row, { ...row, reason: 'paused' }])).toBe('checkout.noAvailableSlots');
  expect(emptyDeliverySlotsLabel(true, true, [{ ...row, reason: 'out_of_range' }])).toBe('error.outOfRange');
  expect(emptyDeliverySlotsLabel(true, true, [{ ...row, reason: 'scheduling_disabled' }])).toBe('checkout.schedulingDisabled');
  expect(emptyDeliverySlotsLabel(true, false, null)).toBe('checkout.slotsUnverified');
  expect(emptyDeliverySlotsLabel(false, false, null)).toBe('address.chooseAddress');
});
