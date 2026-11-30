import type { MerchantOrder } from './types';

export const MERCHANT_QUEUE_FILTER =
  'and(status.not.in.(delivered,cancelled,rejected),or(payment_method.eq.cash_on_delivery,payment_status.eq.paid)),and(status.eq.delivered,fulfillment_type.eq.self_delivery,payment_method.eq.cash_on_delivery,payment_status.eq.pending)';

export function needsCashConfirmation(row: Pick<MerchantOrder, 'status' | 'fulfillment_type' | 'payment_status' | 'payment_method'>) {
  return row.status === 'delivered' && row.fulfillment_type === 'self_delivery' &&
    row.payment_method === 'cash_on_delivery' && row.payment_status === 'pending';
}

function active(row: MerchantOrder) {
  if (needsCashConfirmation(row)) return true;
  return !['delivered', 'rejected', 'cancelled'].includes(row.status) &&
    (row.payment_method === 'cash_on_delivery' || row.payment_status === 'paid');
}

/** Apply updates observed while the SELECT was in flight after its snapshot. */
export function reconcileTickets(snapshot: MerchantOrder[], changes: Iterable<MerchantOrder>): MerchantOrder[] {
  const tickets = new Map(snapshot.filter(active).map(row => [row.id, row]));
  for (const row of changes) {
    if (active(row)) tickets.set(row.id, { ...tickets.get(row.id), ...row });
    else tickets.delete(row.id);
  }
  return [...tickets.values()].sort((a, b) => a.placed_at.localeCompare(b.placed_at) || a.id.localeCompare(b.id));
}
