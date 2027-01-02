import type { Restaurant } from '../data/types';
import { effectiveIsOpen } from './openHours';
import { scheduledOrdersEnabled } from './scheduledOrders';

// A closed kitchen may still offer future slots. Checkout must verify a real
// slot against the selected address before accepting such an order.
export function basketTiming(restaurant: Restaurant | null, checked: boolean) {
  if (!checked) return 'checking';
  if (!restaurant || restaurant.availability === null) return 'unavailable';
  if (effectiveIsOpen(restaurant)) return 'open';
  return !restaurant.menuOnly && scheduledOrdersEnabled(restaurant.id) ? 'schedule' : 'closed';
}

// A pending checkout may have committed: recovery always wins over blocking
// new orders. A prescription basket cannot start a new checkout or route around
// its required removal, even if the venue cannot accept cash.
export function cartCheckoutAction(input: {
  timing: ReturnType<typeof basketTiming>;
  pending: boolean;
  hasPrescription: boolean;
  cashUnavailable: boolean;
  invalidQuantity: boolean;
}) {
  if (input.pending) return 'recover';
  if (input.timing === 'checking') return 'checking';
  if (input.timing === 'unavailable') return 'retry';
  if (input.timing === 'closed') return 'chooseNearby';
  if (input.hasPrescription) return 'removePrescription';
  if (input.cashUnavailable) return 'chooseNearby';
  if (input.invalidQuantity) return 'invalidQuantity';
  return input.timing === 'schedule' ? 'schedule' : 'checkout';
}
