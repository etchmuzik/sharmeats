import { isIndependentPurchase } from './independentPurchase';
import type { VerticalId } from '../data/types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

// Keep shared order and timeline keys stable, including when the order changes
// after a refresh. Grocery orders override these food-specific labels.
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

// A purchased order is accepted and managed by Sharm Eats. Keep the
// restaurant's name on the receipt, without attributing our actions to it.
const purchaseLabels = new Map([
  ['order.statusAccepted', 'purchase.accepted'],
  ['order.statusPreparing', 'purchase.preparing'],
  ['order.restaurantRecovery', 'purchase.pending'],
  ['order.kitchenProgressRecovery', 'purchase.checking'],
  ['order.kitchenSees', 'purchase.notes'],
  ['order.cancelConfirmBody', 'purchase.cancel'],
  ['order.cancelFailed', 'purchase.cancelFailed'],
  ['order.rejectedBody', 'purchase.declined'],
  ['order.declineReason', 'purchase.declined'],
  ['order.getHelp', 'purchase.support'],
  ['inbox.kitchenReply', 'purchase.reply'],
  ['chat.restaurant', 'purchase.team'],
  ['chat.audience', 'purchase.chat'],
  ['chat.empty', 'purchase.emptyChat'],
  ['contact.pickupDelay', 'purchase.delay'],
  ['push.primerOrderBody', 'purchase.push'],
  ['substitution.title', 'purchase.reply'],
  ['substitution.syncError', 'purchase.syncError'],
  ['substitution.pending', 'purchase.replacement'],
  ['substitution.expired', 'purchase.expired'],
]);

export function trackingCopy(t: Translate, verticalId?: VerticalId, restaurantId?: string): Translate {
  if (isIndependentPurchase(restaurantId)) return (key, params) => t(purchaseLabels.get(key) ?? key, params);
  if (verticalId !== 'grocery') return t;
  return (key, params) => t(storeLabels.has(key) ? `grocery.${key}` : key, params);
}
