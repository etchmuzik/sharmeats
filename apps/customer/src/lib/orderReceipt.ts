import type { CartItem, Order } from '../data/types';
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
