import type { CartItem, Order, OrderMessage } from '../data/types';
import type { Locale } from '../store/session';
import { formatNumber } from './format';
import { receiptPaymentKey } from './orderReceipt';
import { timestampMs } from './timestampMs';

/** An overdue estimate is independent of any later deadline for a credit. */
export function deliveryClock(order: Pick<Order, 'scheduledFor' | 'etaAt'>, now: number) {
  const remaining = (order.scheduledFor ?? order.etaAt) - now;
  return remaining > 0
    ? { overdue: false, minutes: Math.ceil(remaining / 60_000) } as const
    : { overdue: true, minutes: null } as const;
}

/** Use the current stage's confirmed time, never the device poll or GPS time. */
export function lastStageAt(order: Pick<Order, 'status' | 'history' | 'placedAt'>) {
  let result = order.status === 'placed' ? timestampMs(order.placedAt) : undefined;
  for (const entry of order.history ?? []) {
    if (entry?.status !== order.status) continue;
    const at = timestampMs(entry.at);
    if (at !== undefined && (result === undefined || result < at)) result = at;
  }
  return result;
}

export function orderPaymentKey(order: Pick<Order, 'status' | 'paymentStatus' | 'paymentMethodKind'>) {
  if ((order.status === 'cancelled' || order.status === 'rejected') &&
    (!order.paymentStatus || order.paymentStatus === 'pending')) {
    return order.paymentMethodKind === 'cash' ? 'order.noPaymentDue' : 'order.checkPayment';
  }
  return receiptPaymentKey(order);
}

export function mealSummary(items: Pick<CartItem, 'name' | 'quantity'>[], locale: Locale) {
  return {
    count: items.reduce((total, item) => total + item.quantity, 0),
    names: items.map(item => item.quantity > 1 ? `${formatNumber(item.quantity, locale)}× ${item.name}` : item.name).join(' · '),
  };
}

/** A realtime delivery can beat the first thread read. Keep both and deduplicate. */
export function mergeMessages(current: OrderMessage[], history: OrderMessage[]) {
  const byId = new Map(current.map(message => [message.id, message]));
  for (const message of history) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.createdAt - b.createdAt);
}
