import { expect, it } from 'vitest';
import { receiptAmounts, receiptLineTotal, receiptPaymentKey, receiptPaymentLabel } from './orderReceipt';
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

it('translates the recorded payment method and keeps a historical masked card label', () => {
  const ar = (key: string) => ({ 'payment.cash': 'كاش عند الاستلام', 'payment.card': 'بطاقة' }[key] ?? key);
  expect(receiptPaymentLabel({ paymentMethodKind: 'cash', paymentLabel: 'Cash on delivery' }, ar)).toBe('كاش عند الاستلام');
  expect(receiptPaymentLabel({ paymentMethodKind: 'card', paymentLabel: 'Card' }, ar)).toBe('بطاقة');
  expect(receiptPaymentLabel({ paymentMethodKind: 'card', paymentLabel: 'Visa •••• 1234' }, ar)).toBe('Visa •••• 1234');
  expect(receiptPaymentLabel({ paymentMethodKind: 'instapay', paymentLabel: 'InstaPay' }, ar)).toBe('InstaPay');
});
