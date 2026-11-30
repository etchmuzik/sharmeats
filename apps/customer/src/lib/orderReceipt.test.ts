import { expect, it } from 'vitest';
import { receiptDeliveryTiming, receiptEventTime, terminalReceipt, receiptAmounts, receiptLineTotal, receiptPaymentKey, receiptPaymentLabel } from './orderReceipt';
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

it('shows recorded terminal events for modern and archived receipts and keeps active orders on live timing', () => {
  const confirmed = Date.parse('2026-11-30T04:12:00Z');
  const previous = confirmed - 60_000;
  const delivered = { status: 'delivered', deliveredAt: confirmed,
    history: [{ status: 'delivered', at: previous }] } as const;
  expect(terminalReceipt({ ...delivered, history: [...delivered.history] })).toEqual({ key: 'status.delivered', at: confirmed });
  expect(terminalReceipt({ status: 'delivered', history: [...delivered.history] })).toEqual({ key: 'status.delivered', at: previous });
  expect(terminalReceipt({ status: 'delivered', history: [] })).toEqual({ key: 'status.delivered', at: undefined });
  expect(terminalReceipt({ status: 'delivered', deliveredAt: NaN, history: [
    {status: 'delivered', at: NaN}, {status: 'delivered', at: previous},
  ] })).toEqual({ key: 'status.delivered', at: previous });
  expect(terminalReceipt({ status: 'cancelled', history: [...delivered.history] })).toEqual({ key: 'status.cancelled', at: undefined });
  for (const status of ['cancelled', 'rejected'] as const) {
    expect(terminalReceipt({ status, deliveredAt: confirmed, history: [{ status, at: previous }] })).toEqual({ key: `status.${status}`, at: previous });
  }
  for (const status of ['placed', 'accepted', 'preparing', 'ready', 'picked_up', 'out_for_delivery'] as const) {
    expect(terminalReceipt({ status, history: [] })).toBeNull();
  }
  expect(receiptEventTime(confirmed, 'en')).toMatch(/2026.*6:12/);
  expect(receiptEventTime(confirmed, 'ar')).toContain('٢٠٢٦');
});

it('keeps the selected arrival in Cairo while showing a credit deadline only for its recorded SLA', () => {
  const arrival = Date.parse('2026-11-30T04:12:00Z');
  const asap = arrival - 3_600_000;
  const scheduled = receiptDeliveryTiming({ scheduledFor: arrival, etaAt: arrival }, 'en');
  expect(scheduled.arrival).toMatch(/6:12/);
  expect(scheduled.creditDeadline).toMatch(/6:27/);
  const historical = receiptDeliveryTiming({ scheduledFor: arrival, etaAt: asap }, 'en');
  expect(historical).toEqual({ arrival: scheduled.arrival, creditDeadline: null });
  expect(receiptDeliveryTiming({ scheduledFor: arrival, etaAt: asap }, 'ar').arrival).toContain('٦:١٢');
  const immediate = receiptDeliveryTiming({ etaAt: asap }, 'en');
  expect(immediate.arrival).toMatch(/5:12/);
  expect(immediate.creditDeadline).toMatch(/5:27/);
  const summer = receiptDeliveryTiming({ etaAt: Date.parse('2026-07-01T21:53:00Z') }, 'ar');
  expect(summer.arrival).toContain('١٢:٥٣');
  expect(summer.creditDeadline).toContain('١:٠٨');
});
