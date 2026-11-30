import { expect, it } from 'vitest';
import { receiptAmounts, receiptLineTotal, receiptPaymentKey } from './orderReceipt';
import type { CartItem, Order } from '../data/types';

it('reconciles the recorded receipt with tips, promotion and small-order fee and keeps each line historical', () => {
  const line: CartItem = { itemId: 'i', lineId: 'l', restaurantId: 'r', name: 'Meal', image: '', quantity: 2,
    basePriceEgp: 80, modifierChoices: [{ optionId: 'o', modifierId: 'm', optionName: 'Cheese', modifierName: 'Extras', priceDeltaEgp: 20 }] };
  expect(receiptLineTotal(line)).toBe(200);
  expect(receiptLineTotal({ ...line, lineTotalEgp: 190 })).toBe(190);
  const order = { subtotalEgp: 190, deliveryFeeEgp: 30, serviceFeeEgp: 2, smallOrderFeeEgp: 10,
    tipEgp: 15, discountEgp: 30, taxEgp: 0, totalEgp: 217 } as Order;
  expect(receiptAmounts(order).reduce((a, r) => a + r.amount, 0)).toBe(order.totalEgp);
  expect(receiptPaymentKey({ paymentMethodKind: 'card', paymentStatus: 'pending' })).toBe('order.awaitingPayment');
  expect(receiptPaymentKey({ paymentMethodKind: 'cash', paymentStatus: 'pending' })).toBe('order.payOnDelivery');
});
