import { dispatchOfferAt } from './dispatch';
import type { OpsOrder } from './types';

export const lanes = ['needs', 'waiting', 'accepted', 'payment', 'scheduled', 'self', 'review'] as const;
export type Lane = typeof lanes[number];

export function dispatchLane(order: OpsOrder, now: number, checking: boolean): Lane {
  if (order.fulfillment_type === 'self_delivery') return 'self';
  if (checking) return 'review';
  if (order.assigned_driver_id) return order.rider ? 'accepted' : 'waiting';
  if (order.fulfillment_type !== 'platform' || !['placed', 'accepted', 'preparing', 'ready'].includes(order.status)) return 'review';
  if ((dispatchOfferAt(order) ?? 0) > now) return 'scheduled';
  if (order.payment_method !== 'cash_on_delivery' && order.payment_status !== 'paid') return 'payment';
  return 'needs';
}
