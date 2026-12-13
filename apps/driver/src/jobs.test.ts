import { describe, expect, it, vi } from 'vitest';
import { canShowLastJob, normalizeAddressSnapshot, normalizeJob } from './jobs';

// These assertions exercise driver logic in Node, not Expo's native manifest.
vi.mock('expo-constants', () => ({ default: {} }));

describe('driver job normalization', () => {
  it('maps snake_case address snapshots without dropping hotel handoff details', () => {
    expect(
      normalizeAddressSnapshot({
        kind: 'hotel',
        hotel_name: 'Coral Hotel',
        room_number: '418',
        street_text: 'Peace Road',
        beach_name: 'Sharks Bay',
      }),
    ).toMatchObject({
      kind: 'hotel',
      hotelName: 'Coral Hotel',
      roomNumber: '418',
      streetText: 'Peace Road',
      beachName: 'Sharks Bay',
    });
  });

  it('normalizes joined restaurant geo and legacy item quantity', () => {
    const job = normalizeJob({
      id: 'order-1',
      short_code: 'SE-1001',
      restaurant_name: 'Test Kitchen',
      status: 'ready',
      payment_method: 'cash_on_delivery',
      payment_status: 'pending',
      total_egp: 200,
      subtotal_egp: 160,
      delivery_fee_egp: 30,
      tip_egp: 10,
      items: [{ name: 'Koshari', qty: 2 }],
      address_snapshot: {},
      restaurants: [{ geo: 'point-wkb' }],
    });

    expect(job).not.toBeNull();
    expect(job?.restaurant_geo).toBe('point-wkb');
    // A legacy order (pre-mig-160) carries no requiresPrescription key, so the
    // normalizer must default it to FALSE — never undefined, which would read
    // as "unknown" at a handover, and never true.
    expect(job?.items).toEqual([
      { name: 'Koshari', quantity: 2, notes: null, choices: [], requiresPrescription: false },
    ]);
  });

  it('returns null for an absent order row', () => {
    expect(normalizeJob(null)).toBeNull();
  });
});


it('preserves selected size, extras, removals and special instructions on the driver bag check', () => {
  const order = normalizeJob({ items: [{ name:'Wrap', quantity:2, notes:'Pack separately',
    modifierChoices:[{modifierName:'Size',optionName:'Large'},{optionName:'Extra cheese'},{optionName:'No onion'}],
  }] });
  expect(order?.items[0]).toMatchObject({ quantity:2, notes:'Pack separately', choices:['Size · Large','Extra cheese','No onion'] });
});

it('exposes a pickup hold only on the active pickup and clears it after the kitchen resumes', () => {
  const row = { id: 'o', status: 'preparing', item_recovery_id: 'proposal' };
  expect(normalizeJob(row)?.pickupOnHold).toBe(true);
  expect(normalizeJob(row)).not.toHaveProperty('item_recovery_id');
  expect(normalizeJob({ ...row, item_recovery_id: null })?.pickupOnHold).toBe(false);
  expect(normalizeJob({ ...row, status: 'cancelled' })?.pickupOnHold).toBe(false);
  expect(normalizeJob({ status: 'ready' })?.pickupOnHold).toBe(false);
});

it('keeps the previous job only during a transport outage and clears it on an assignment or session denial', () => {
  expect(canShowLastJob({ message: 'TypeError: Failed to fetch', code: '' })).toBe(true);
  expect(canShowLastJob(new TypeError('Network request failed'))).toBe(true);
  expect(canShowLastJob({ status: 503 })).toBe(true);
  expect(canShowLastJob({ status: 401, message: 'fetch failed' })).toBe(false);
  expect(canShowLastJob({ code: '42501', message: 'permission denied' })).toBe(false);
  expect(canShowLastJob({ code: 'PGRST116', message: 'No rows' })).toBe(false);
});
