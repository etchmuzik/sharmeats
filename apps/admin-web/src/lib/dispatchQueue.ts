import { dispatchOfferAt } from './dispatch';
import type { OpsOrder } from './types';

export const lanes = ['needs', 'waiting', 'accepted', 'payment', 'purchase', 'scheduled', 'self', 'review'] as const;
export type Lane = typeof lanes[number];

export type PurchaseStatus = 'standard' | 'purchase_pending' | 'purchased' | 'unverified';
export type PurchaseSnapshot = { can_open: boolean; orders: Record<string, PurchaseStatus> };

export function purchaseStatus(snapshot: PurchaseSnapshot | null, id: string): PurchaseStatus {
  const value = snapshot?.orders[id];
  return value === 'standard' || value === 'purchase_pending' || value === 'purchased' ? value : 'unverified';
}

export function purchaseAllowsOffer(order: OpsOrder, purchase: PurchaseStatus) {
  return purchase === 'standard' || (purchase === 'purchased' && ['preparing', 'ready'].includes(order.status));
}

export function dispatchLane(order: OpsOrder, now: number, checking: boolean, purchase: PurchaseStatus = 'standard'): Lane {
  if (order.fulfillment_type === 'self_delivery') return 'self';
  if (checking) return 'review';
  if (order.assigned_driver_id) return order.rider ? 'accepted' : 'waiting';
  if (order.fulfillment_type !== 'platform' || !['placed', 'accepted', 'preparing', 'ready'].includes(order.status)) return 'review';
  if ((dispatchOfferAt(order) ?? 0) > now) return 'scheduled';
  if (order.payment_method !== 'cash_on_delivery' && order.payment_status !== 'paid') return 'payment';
  if (purchase === 'unverified') return 'review';
  if (!purchaseAllowsOffer(order, purchase)) return 'purchase';
  return 'needs';
}
