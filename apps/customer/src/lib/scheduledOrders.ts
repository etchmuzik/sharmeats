import { isIndependentPurchase } from './independentPurchase';

/**
 * Scheduled ordering is a release-gated capability, not only a checkout control.
 *
 * The availability API verifies a selected time against the merchant's hours.
 * Offering future orders also requires acceptance, kitchen progression and
 * dispatch to respect the preparation window.
 *
 * Fail closed. Enable only after the complete scheduled-order lifecycle has
 * production evidence.
 */
export function scheduledOrdersEnabled(restaurantId?: string | null): boolean {
  return !isIndependentPurchase(restaurantId) && process.env.EXPO_PUBLIC_SCHEDULED_ORDERS_ENABLED === 'true';
}
