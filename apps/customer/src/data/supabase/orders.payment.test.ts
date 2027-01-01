import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateOrderInput } from '../repositories/orders';
import type { PaymentMethodKind } from '../types';

const mocks = vi.hoisted(() => {
  const rpc = vi.fn();
  const getUser = vi.fn();
  return { rpc, getUser };
});

vi.mock('./client', () => ({
  getSupabase: () => ({
    auth: { getUser: mocks.getUser },
    rpc: mocks.rpc,
  }),
}));

const { ordersRepoSupabase } = await import('./orders');

const input: CreateOrderInput = {
  restaurantId: 'restaurant-1',
  restaurantName: 'Restaurant',
  items: [],
  address: { id: 'address-1', kind: 'hotel', label: 'Hotel' },
  payment: { kind: 'cash', label: 'Cash on delivery' },
  deliveryFeeEgp: 30,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'customer-1' } } });
});

describe('Supabase order payment conversion', () => {
  it.each<PaymentMethodKind>(['fawry', 'vodafone_cash', 'instapay', 'card', 'apple_pay'])(
    'rejects persisted %s before invoking place_order in cash-only mode',
    async (kind) => {
      await expect(
        ordersRepoSupabase.create({
          ...input,
          payment: { kind, label: kind },
        }),
      ).rejects.toThrow(/not available/i);

      expect(mocks.rpc).not.toHaveBeenCalled();
    },
  );
});

describe('checkout quote and customer consent', () => {
  it('sends the displayed grand total, each component price, the kitchen note and retry identity', async () => {
    const rejected = { message: 'ORDER_PRICE_CHANGED' };
    mocks.rpc.mockResolvedValue({ data: null, error: rejected });
    await expect(ordersRepoSupabase.create({
      ...input, expectedTotalEgp: 310, idempotencyKey: 'same-attempt',
      items: [{
        itemId: 'burger', lineId: 'l', restaurantId: 'r', name: 'Burger', image: '',
        basePriceEgp: 100, quantity: 2,
        modifierChoices: [
          { modifierId: 'size', modifierName: 'Size', optionId: 'lg', optionName: 'Large', priceDeltaEgp: 20 },
          { modifierId: 'extras', modifierName: 'Extra', optionId: 'ch', optionName: 'Cheese', priceDeltaEgp: 20 },
        ],
        notes: 'بدون: بصل\nالصوص لوحده',
      }],
    })).rejects.toEqual(rejected);
    expect(mocks.rpc).toHaveBeenCalledWith('place_order', expect.objectContaining({
      p_expected_total_egp: 310, p_idempotency_key: 'same-attempt',
      p_cart: [{ item_id: 'burger', quantity: 2, modifier_option_ids: ['lg', 'ch'],
        expected_item_name: 'Burger', expected_modifier_labels: { lg: ['Size', 'Large'], ch: ['Extra', 'Cheese'] },
        expected_base_price_egp: 100, expected_modifier_prices: { lg: 20, ch: 20 },
        notes: 'بدون: بصل\nالصوص لوحده' }],
    }));
  });

  it('returns all fee components and fails on an incomplete quote', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [{ delivery_fee_egp: 8, service_fee_egp: 11, small_order_fee_egp: 6,
      discount_egp: 2, total_egp: 130, minimum_order_egp: 110, below_minimum: false }], error: null })
      .mockResolvedValueOnce({ data: [{ total_egp: 130 }], error: null });
    await expect(ordersRepoSupabase.quoteCheckout('r', 'hotel', 100, 7, 'SAVE')).resolves.toEqual({
      deliveryFeeEgp: 8, serviceFeeEgp: 11, smallOrderFeeEgp: 6, discountEgp: 2, totalEgp: 130,
      minimumOrderEgp: 110, belowMinimum: false,
    });
    expect(mocks.rpc).toHaveBeenCalledWith('quote_checkout', { p_restaurant_id: 'r', p_address_id: 'hotel',
      p_subtotal_egp: 100, p_tip_egp: 7, p_promo_code: 'SAVE' });
    await expect(ordersRepoSupabase.quoteCheckout('r', 'hotel', 100, 7)).rejects.toThrow('CHECKOUT_QUOTE_UNAVAILABLE');
  });
});

it('quotes and places two servings as one selection, reviews the raw name and verifies the combined price', async () => {
  const items = [{ itemId: 'burger', lineId: 'l', restaurantId: 'r', name: 'Burger', image: '',
    quantity: 3, basePriceEgp: 100, modifierChoices: [{ modifierId: 'extras', modifierName: 'Extras',
      optionId: 'ch', catalogOptionName: 'Cheese', optionName: '2 × Cheese', quantity: 2, unitPriceDeltaEgp: 15, priceDeltaEgp: 30 }] }];
  const selection = { quantity: 3, modifier_option_ids: ['ch'], modifier_quantities: { ch: 2 } };
  mocks.rpc.mockResolvedValueOnce({ data: [{}], error: null });
  await ordersRepoSupabase.prepareCart('r', items);
  expect(mocks.rpc).toHaveBeenCalledWith('prepare_cart', expect.objectContaining({
    p_cart: [expect.objectContaining(selection)],
  }));
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'MODIFIER_QUANTITY_INVALID' } });
  await expect(ordersRepoSupabase.create({ ...input, items })).rejects.toMatchObject({ message: 'MODIFIER_QUANTITY_INVALID' });
  expect(mocks.rpc).toHaveBeenCalledWith('place_order', expect.objectContaining({
    p_cart: [expect.objectContaining({ ...selection, expected_modifier_labels: { ch: ['Extras', 'Cheese'] },
      expected_modifier_prices: { ch: 30 } })],
  }));
});

it('sends the advertised purchase price once, without another markup, and refuses a non-cash order', async () => {
  const restaurantId = '8881c5bb-3e17-570f-8d4f-f96957e626d7';
  const basket = {
    ...input, restaurantId, expectedTotalEgp: 140,
    items: [{ itemId: 'pizza', lineId: 'line1', restaurantId, name: 'Pizza', image: '',
      basePriceEgp: 110, quantity: 1, modifierChoices: [] }],
  };
  await expect(ordersRepoSupabase.submitCheckout({ ...basket, payment: { kind: 'card', label: 'Card' } }))
    .rejects.toThrow('PURCHASE_CASH_ONLY');
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'purchase_service_unavailable' } });
  await expect(ordersRepoSupabase.submitCheckout(basket)).rejects.toMatchObject({ message: 'purchase_service_unavailable' });
  expect(mocks.rpc).toHaveBeenCalledWith('place_order', expect.objectContaining({
    p_restaurant_id: restaurantId, p_expected_total_egp: 140, p_payment_method: 'cash_on_delivery',
    p_cart: [expect.objectContaining({ expected_base_price_egp: 110, quantity: 1 })],
  }));
});
