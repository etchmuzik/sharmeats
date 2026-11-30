import type { CartItem, Order } from '../data/types';
import type { Locale } from '../store/session';
import { formatTime } from './format';
import { confirmedDeliveryTime } from './openHours';
import { latestArrivalAt } from './tracking';
import { timestampMs } from './timestampMs';
import { localizedPayment } from './payments';

export function receiptLineTotal(line: CartItem): number {
  return line.lineTotalEgp ?? (line.basePriceEgp + (line.modifierChoices ?? []).reduce((sum, c) => sum + c.priceDeltaEgp, 0)) * line.quantity;
}

export function receiptAmounts(order: Order) {
  return [
    { key: 'checkout.subtotal', amount: order.subtotalEgp },
    { key: 'checkout.delivery', amount: order.deliveryFeeEgp },
    { key: 'checkout.serviceFee', amount: order.serviceFeeEgp },
    { key: 'checkout.smallOrderFee', amount: order.smallOrderFeeEgp },
    { key: 'checkout.tax', amount: order.taxEgp },
    { key: 'checkout.discount', amount: -(order.discountEgp ?? 0) },
    { key: 'checkout.tip', amount: order.tipEgp },
  ].filter(row => row.amount !== 0 || row.key === 'checkout.delivery' || row.key === 'checkout.subtotal');
}

export function receiptPaymentKey(order: Pick<Order, 'paymentMethodKind' | 'paymentStatus'>) {
  switch (order.paymentStatus) {
    case 'paid': return 'order.paid';
    case 'failed': return 'order.paymentFailed';
    case 'refunded': return 'order.refunded';
    default: return order.paymentMethodKind === 'cash' ? 'order.payOnDelivery' : 'order.awaitingPayment';
  }
}

export function receiptPaymentLabel(order: Pick<Order, 'paymentMethodKind' | 'paymentLabel'>, t: (key: string) => string): string {
  const { paymentMethodKind: kind, paymentLabel: label } = order;
  // Historical card receipts can name a specific instrument instead of the generic payment method.
  if (kind === 'card' && label.trim() && label.trim().toLowerCase() !== 'card') return label;
  return localizedPayment(t, { kind, label, subline: '' }).label;
}

export function terminalReceipt(order: Pick<Order, 'status' | 'deliveredAt' | 'history'>) {
  const { status } = order;
  if (status !== 'delivered' && status !== 'cancelled' && status !== 'rejected') return null;
  const completion = status === 'delivered' ? timestampMs(order.deliveredAt) : undefined;
  let at = completion;
  if (at === undefined) {
    for (const entry of order.history ?? []) {
      if (entry?.status !== status) continue;
      at = timestampMs(entry.at);
      if (at !== undefined) break;
    }
  }
  return { key: `status.${status}` as const, at };
}

export function receiptEventTime(at: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : locale, {
    timeZone: 'Africa/Cairo', year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(at);
}

export function receiptDeliveryTiming(order: Pick<Order, 'scheduledFor' | 'etaAt'>, locale: Locale) {
  const arrival = order.scheduledFor ?? order.etaAt;
  const format = (at: number) => order.scheduledFor == null ? formatTime(new Date(at), locale) : confirmedDeliveryTime(at, locale);
  // Older scheduled orders stored an ASAP ETA as their financial SLA anchor.
  // Keep the selected arrival time without advertising a conflicting credit deadline.
  const matchingSla = order.scheduledFor == null || order.scheduledFor === order.etaAt;
  return { arrival: format(arrival), creditDeadline: matchingSla ? format(latestArrivalAt(arrival)) : null };
}
