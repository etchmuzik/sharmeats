// Notification-preference filtering for the expo-push fan-out (mig 138).
//
// Split out of index.ts so the decision can be unit-tested under `deno test`
// (same pattern as copy.ts and paymob-webhook/verify.ts). index.ts owns the I/O;
// this module owns the rule.

/**
 * Events that IGNORE the `transactional` preference.
 *
 * The settings switch is a real control, but it must not suppress a message
 * whose absence costs someone money, a hand-over, or time standing in the
 * street. Each entry earns its place:
 *
 *  - order_out_for_delivery — the courier is heading to the customer.
 *  - order_ready_pickup — the driver must collect the order now.
 *  - Item choices and handoff interruptions block fulfilment until resolved.
 *    No alert can authorize an item change or confirm a physical handoff.
 *  - order_rejected / order_cancelled / order_cancelled_merchant /
 *    order_cancelled_driver — the awaited thing is NOT coming. Silence is the
 *    worst outcome: they keep waiting.
 *  - payment_failed / order_paid / credit_issued — money moved, or failed to.
 *  - new_offer — a driver's job offer; suppressing it costs them income and
 *    strands the order. Driver-side muting belongs in a driver setting.
 *  - order_placed_merchant — the merchant's only signal to accept an order.
 *  - settlement_paid / settlement_finalized — financial records.
 *  - kyc_approved / kyc_rejected / kyc_submitted — compliance outcomes that
 *    gate someone's ability to work.
 *
 * Deliberately suppressible: order_accepted, order_delivered, new_message,
 * support_reply, support_new_message, low_rating, tier_promoted,
 * referral_rewarded. Campaigns have separate opt-in rules. Informational or social — muting them still
 * leaves every order completable.
 */
export const ESSENTIAL_EVENTS = new Set<string>([
  'order_out_for_delivery',
  'order_item_decision',
  'customer_handoff_request',
  'merchant_handoff_request',
  'driver_handoff_update',
  'driver_pickup_update',
  'merchant_ticket_update',
  'order_ready_pickup',
  'order_rejected',
  'order_cancelled',
  'order_cancelled_merchant',
  'order_cancelled_driver',
  'payment_failed',
  'order_paid',
  'order_refunded',
  'credit_issued',
  'new_offer',
  'order_placed_merchant',
  // Booking actions requiring a reply or changing a commitment.
  // Routine meal confirmation follows the optional order_accepted rule.
  'kitchen_requested',
  'kitchen_quoted',
  'kitchen_declined',
  'kitchen_customer_cancelled',
  'kitchen_provider_cancelled',
  'kitchen_quote_accepted',
  // Courier parcels: someone is waiting with cash and a parcel, or is not coming.
  'courier_offer',
  'courier_cancelled_driver',
  'courier_accepted',
  'courier_problem',
  'courier_cancelled',
  'settlement_paid',
  'settlement_finalized',
  'kyc_approved',
  'kyc_rejected',
  'kyc_submitted',
]);

export interface PrefRow {
  user_id: string;
  transactional: boolean;
}

/**
 * Which of `userIds` should still receive `event`.
 *
 * Rules:
 *  - an ESSENTIAL event goes to everyone, always;
 *  - a missing prefs row means DEFAULT ON (mig 138), so only an explicit
 *    `transactional === false` suppresses;
 *  - `prefRows === null` means the lookup FAILED — fail OPEN and send, because
 *    dropping a wanted order update is worse than one extra notification.
 *    (Marketing is the opposite: it fails closed, in send_push_campaign.)
 */
export function recipientsAfterPrefs(
  event: string,
  userIds: string[],
  prefRows: PrefRow[] | null,
): string[] {
  if (ESSENTIAL_EVENTS.has(event)) return userIds;
  if (prefRows === null) return userIds;
  const optedOut = new Set(prefRows.filter((p) => p.transactional === false).map((p) => p.user_id));
  if (optedOut.size === 0) return userIds;
  return userIds.filter((id) => !optedOut.has(id));
}
