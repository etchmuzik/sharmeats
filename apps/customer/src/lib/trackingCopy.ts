import type { VerticalId } from '../data/types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

// Keep shared order and timeline keys stable, including when the order changes
// after a refresh. Only grocery orders override these food-specific labels.
const storeLabels = new Set([
  'status.preparing',
  'order.statusAccepted',
  'order.statusPreparing',
  'order.restaurantRecovery',
  'order.kitchenProgressRecovery',
  'order.kitchenSees',
  'order.cancelConfirmBody',
  'order.cancelFailed',
  'order.rejectedBody',
  'order.declineReason',
  'order.messageRestaurant',
  'inbox.kitchenReply',
  'chat.restaurant',
  'chat.audience',
  'chat.empty',
  'review.food',
  'review.pickBoth',
  'orderHelp.food_quality',
  'orderHelp.food_safety',
  'contact.pickupDelay',
  'push.primerOrderTitle',
  'push.primerOrderBody',
  'substitution.title',
  'substitution.syncError',
  'substitution.pending',
  'substitution.unavailable',
  'substitution.expired',
  'substitution.reviewRemaining',
  'substitution.remainingHint',
]);

export function trackingCopy(t: Translate, verticalId?: VerticalId): Translate {
  if (verticalId !== 'grocery') return t;
  return (key, params) => t(storeLabels.has(key) ? `grocery.${key}` : key, params);
}
