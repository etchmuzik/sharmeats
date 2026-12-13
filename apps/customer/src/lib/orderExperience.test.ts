import { describe, expect, it } from 'vitest';
import type { OrderMessage } from '../data/types';
import { deliveryClock, lastStageAt, mealSummary, mergeMessages, orderPaymentKey } from './orderExperience';

describe('Live delivery and history', () => {
  it('never prints a zero-minute countdown and respects scheduled arrival over an old ASAP estimate', () => {
    expect(deliveryClock({ etaAt: 1 }, 0)).toEqual({ overdue: false, minutes: 1 });
    expect(deliveryClock({ etaAt: 5 }, 5)).toEqual({ overdue: true, minutes: null });
    expect(deliveryClock({ etaAt: 0, scheduledFor: 120_001 }, 60_000)).toEqual({ overdue: false, minutes: 2 });
    expect(deliveryClock({ etaAt: 500, scheduledFor: 100 }, 101).overdue).toBe(true);
  });

  it('uses a matching server event rather than an unrelated time', () => {
    const order = { status: 'preparing' as const, placedAt: 10, history: [
      { status: 'preparing' as const, at: 20 },
      { status: 'preparing' as const, at: 14 },
      { status: 'accepted' as const, at: 23 },
    ] };
    expect(lastStageAt(order)).toBe(20);
    expect(lastStageAt({ ...order, status: 'placed' })).toBe(10);
    expect(lastStageAt({ ...order, status: 'ready' })).toBeUndefined();
  });

  it.each(['cancelled', 'rejected'] as const)('uses settlement status on %s receipts', status => {
    const card = { status, paymentMethodKind: 'card' as const };
    expect(orderPaymentKey(card)).toBe('order.checkPayment');
    expect(orderPaymentKey({ ...card, paymentStatus: 'pending' })).toBe('order.checkPayment');
    expect(orderPaymentKey({ ...card, paymentStatus: 'paid' })).toBe('order.paid');
    expect(orderPaymentKey({ ...card, paymentStatus: 'failed' })).toBe('order.paymentFailed');
    expect(orderPaymentKey({ ...card, paymentStatus: 'refunded' })).toBe('order.refunded');
    expect(orderPaymentKey({ status, paymentMethodKind: 'cash' })).toBe('order.noPaymentDue');
    expect(orderPaymentKey({ status: 'preparing', paymentMethodKind: 'cash' })).toBe('order.payOnDelivery');
  });

  it('counts units rather than lines and keeps the saved meal recognizable', () => {
    expect(mealSummary([{ name: 'Pizza', quantity: 3 }, { name: 'Pasta', quantity: 1 }], 'en'))
      .toEqual({ count: 4, names: '3× Pizza · Pasta' });
  });

  it('keeps messages received as the thread loads without duplicates', () => {
    const message: OrderMessage = {
      id: 'new', orderId: 'one', senderId: 'test', senderRole: 'driver',
      body: 'Almost there', createdAt: 40, readAt: null,
    };
    const old = { ...message, id: 'old', createdAt: 10 };
    expect(mergeMessages([message], [old, message])).toEqual([old, message]);
    expect(mergeMessages([message], [old])).toEqual([old, message]);
  });
});
