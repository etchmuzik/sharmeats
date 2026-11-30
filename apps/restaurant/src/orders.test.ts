import { translate } from './i18n';
import { describe, expect, it } from 'vitest';
import {
  allergenLabel,
  canRejectKitchenOrder,
  kitchenChoices,
  needsCashConfirmation,
  nextKitchenStep,
  kitchenAddress,
  isActive,
  isVisible,
  normalizeRestaurantOrder,
} from './orders';

function rawOrder(addressSnapshot: unknown) {
  return {
    id: 'order-1',
    short_code: 'SE-1001',
    restaurant_id: 'restaurant-1',
    status: 'placed',
    payment_method: 'cash_on_delivery',
    payment_status: 'pending',
    fulfillment_type: 'platform',
    total_egp: 420,
    address_snapshot: addressSnapshot,
    items: [],
    kitchen_notes: null,
    scheduled_for: null,
    placed_at: '2026-07-24T10:00:00.000Z',
    aggregate_allergens: null,
    customer_phone: null,
  };
}

describe('restaurant order normalization', () => {
  it('maps the database snake_case address snapshot used by place_order', () => {
    const order = normalizeRestaurantOrder(
      rawOrder({
        kind: 'hotel',
        label: 'Naama Bay',
        hotel_name: 'Coral Hotel',
        room_number: '418',
        street_text: null,
        beach_name: null,
      }),
    );

    expect(order.address_snapshot).toMatchObject({
      kind: 'hotel',
      label: 'Naama Bay',
      hotelName: 'Coral Hotel',
      roomNumber: '418',
    });
  });

  it('keeps already-normalized camelCase values from realtime payloads', () => {
    const order = normalizeRestaurantOrder(
      rawOrder({
        kind: 'street',
        streetText: 'Peace Road',
        building: '12',
        apartment: '4',
      }),
    );

    expect(order.address_snapshot).toMatchObject({
      kind: 'street',
      streetText: 'Peace Road',
      building: '12',
      apartment: '4',
    });
  });

  it('handles a missing snapshot without inventing address data', () => {
    expect(normalizeRestaurantOrder(rawOrder(null)).address_snapshot).toBeNull();
  });
});

describe('restaurant order policy helpers', () => {
  it('can reject an accepted ticket until preparation starts', () => {
    expect(canRejectKitchenOrder('placed')).toBe(true);
    expect(canRejectKitchenOrder('accepted')).toBe(true);
    for (const status of ['preparing', 'ready', 'picked_up', 'out_for_delivery', 'delivered', 'cancelled', 'rejected'] as const) {
      expect(canRejectKitchenOrder(status)).toBe(false);
    }
  });

  it.each(['delivered', 'cancelled', 'rejected'] as const)(
    'treats %s as terminal',
    (status) => expect(isActive(status)).toBe(false),
  );

  it('shows COD immediately but hides unpaid card orders', () => {
    expect(
      isVisible({ payment_method: 'cash_on_delivery', payment_status: 'pending' }),
    ).toBe(true);
    expect(isVisible({ payment_method: 'card', payment_status: 'pending' })).toBe(false);
    expect(isVisible({ payment_method: 'card', payment_status: 'paid' })).toBe(true);
  });

  it('provides kitchen-safe allergen labels', () => {
    expect(allergenLabel('shellfish')).toBe('Shellfish');
    expect(allergenLabel('sesame')).toBe('Sesame');
  });
});

describe('kitchen ticket instructions', () => {
  it.each([
    ['en', 'Coral Hotel · Room 418 · Reception', 'Size: Large', 'No onions'],
    ['ar', 'Coral Hotel · الغرفة 418 · الاستقبال', 'الحجم: كبير', 'بدون بصل'],
  ] as const)('preserves the group, selections, note, and hotel handoff in %s', (locale, address, size, note) => {
    const [modifierName, optionName] = size.split(': ');
    const order = normalizeRestaurantOrder({
      ...rawOrder({ kind: 'hotel', hotel_name: 'Coral Hotel', room_number: '418', handoff: 'reception' }),
      items: [{ name: 'طبق', quantity: 2, modifierChoices: [
        { modifierName, optionName }, { modifierName: 'Extra', optionName: 'Cheese' }, { optionName: 'Legacy' },
      ], notes: note }],
    });
    expect(kitchenAddress(order.address_snapshot, k => translate(locale, k))).toBe(address);
    expect(kitchenChoices(order.items[0])).toEqual([size, 'Extra: Cheese', 'Legacy']);
    expect(order.items[0].notes).toBe(note);
  });
  it('keeps apartment and landmark details for street deliveries', () => {
    const order = normalizeRestaurantOrder(rawOrder({ kind: 'street', street_text: 'Peace Road', apartment: '4B', landmark: 'Blue gate' }));
    expect(kitchenAddress(order.address_snapshot, k => translate('en', k))).toBe('Peace Road · Apartment 4B · Blue gate');
  });
});

it('keeps self-delivery cash independently actionable until payment is confirmed', () => {
  const order = { ...normalizeRestaurantOrder(rawOrder(null)), fulfillment_type: 'self_delivery' } as const;
  expect(nextKitchenStep({ ...order, status: 'ready' })?.next).toBe('picked_up');
  expect(nextKitchenStep({ ...order, status: 'picked_up' })?.next).toBe('out_for_delivery');
  expect(nextKitchenStep({ ...order, status: 'out_for_delivery' })?.next).toBe('delivered');
  expect(nextKitchenStep({ ...order, status: 'ready', fulfillment_type: 'platform' })).toBeUndefined();
  const delivered = { ...order, status: 'delivered' } as const;
  expect(needsCashConfirmation(delivered)).toBe(true);
  expect(needsCashConfirmation({ ...delivered, payment_status: 'paid' })).toBe(false);
  expect(needsCashConfirmation({ ...delivered, fulfillment_type: 'platform' })).toBe(false);
  expect(needsCashConfirmation({ ...order, status: 'out_for_delivery' })).toBe(false);
});

it('keeps a held kitchen ticket visible while withholding preparation and self-delivery progression', () => {
  const order = normalizeRestaurantOrder({ ...rawOrder(null), status:'accepted', item_recovery_id:'p' });
  expect(isActive(order.status)).toBe(true);
  expect(nextKitchenStep(order)).toBeUndefined();
  expect(nextKitchenStep({ ...order, status:'preparing', fulfillment_type:'self_delivery' })).toBeUndefined();
  expect(nextKitchenStep({ ...order, item_recovery_id:null })?.next).toBe('preparing');
});

it('offers preparation only after the saved window and holds it for unresolved handoffs', () => {
  const start = '2026-12-01T21:45:00Z';
  const order = normalizeRestaurantOrder({ ...rawOrder(null), status: 'accepted',
    scheduled_for: '2026-12-01T22:30:00Z', kitchen_start_at: start, sla_minutes: 30 });
  expect(nextKitchenStep(order, Date.parse(start) - 1)).toBeUndefined();
  expect(nextKitchenStep(order, Date.parse(start))?.next).toBe('preparing');
  expect(nextKitchenStep({ ...order, status: 'preparing', handoff_issue_id: 'request' })).toBeUndefined();
  const oldTicket = { ...order, kitchen_start_at: undefined };
  expect(nextKitchenStep(oldTicket, Date.parse('2026-12-01T21:59:59Z'))).toBeUndefined();
  expect(nextKitchenStep(oldTicket, Date.parse('2026-12-01T22:00:00Z'))?.next).toBe('preparing');
  expect(nextKitchenStep({ ...order, status: 'ready', fulfillment_type: 'self_delivery', handoff_issue_id: 'request' })?.next).toBe('picked_up');
});
