import type { InboxMessage } from '../data/types';
import { routeForNotification } from './notificationRoute';

/** Live requests work independently of push history. Explicitly disable the
 * inbox in builds that don't yet provide its history RPCs. */
export function isInboxEnabled(): boolean {
  const configured = process.env.EXPO_PUBLIC_INBOX_ENABLED;
  return configured === undefined || configured === 'true';
}

export const INBOX_PAGE_SIZE = 20;

/** What one row displays. `t()` resolves the key; literals are used verbatim. */
export interface InboxCopyKeys {
  /** A short CATEGORY label, not a reproduction of the push sentence. */
  titleKey: string;
  detailKey?: string;
  /** Campaign text, already authored for that send — shown verbatim. */
  literalBody?: string;
}

// Past events have no active CTA, even when the original push requested a reply.
const EVENT_DETAILS: Record<string, string> = {
  kitchen_requested: 'inbox.kitchen_requested',
  kitchen_customer_cancelled: 'inbox.kitchen_customer_cancelled',
  kitchen_quote_accepted: 'inbox.kitchen_quote_accepted',
  kitchen_meal_confirmed: 'inbox.kitchen_meal_confirmed',
  kitchen_declined: 'inbox.kitchen_declined',
  kitchen_quoted: 'inbox.kitchen_quoted',
  kitchen_provider_cancelled: 'inbox.kitchen_provider_cancelled',
  order_accepted: 'status.accepted',
  order_ready: 'status.ready',
  order_picked_up: 'status.picked_up',
  order_out_for_delivery: 'status.out_for_delivery',
  order_delivered: 'status.delivered',
  order_rejected: 'status.rejected',
  order_cancelled: 'status.cancelled',
  order_paid: 'order.paid',
  order_refunded: 'order.refunded',
  payment_failed: 'order.paymentFailed',
  driver_assigned: 'inbox.driverAssigned',
  customer_handoff_request: 'inbox.driverRequest',
  order_item_decision: 'substitution.title',
  support_reply: 'profile.support',
  new_message: 'inbox.labelOrder',
};

const EVENT_LABELS: Record<string, string> = {
  kitchen_requested: 'kitchens.provider.title',
  kitchen_customer_cancelled: 'kitchens.provider.title',
  kitchen_quote_accepted: 'kitchens.provider.title',
  kitchen_meal_confirmed: 'kitchens.customer.bookings',
  kitchen_declined: 'kitchens.customer.bookings',
  kitchen_quoted: 'kitchens.customer.bookings',
  kitchen_provider_cancelled: 'kitchens.customer.bookings',
  order_paid: 'inbox.labelOrder',
  order_item_decision: 'inbox.labelOrder',
  order_accepted: 'inbox.labelOrder',
  order_ready: 'inbox.labelOrder',
  order_picked_up: 'inbox.labelOrder',
  order_out_for_delivery: 'inbox.labelOrder',
  order_delivered: 'inbox.labelOrder',
  order_rejected: 'inbox.labelOrder',
  order_cancelled: 'inbox.labelOrder',
  driver_assigned: 'inbox.labelOrder',
  customer_handoff_request: 'inbox.labelOrder',
  order_refunded: 'inbox.labelPayment',
  payment_failed: 'inbox.labelPayment',
  credit_issued: 'inbox.labelReward',
  referral_rewarded: 'inbox.labelReward',
  tier_promoted: 'inbox.labelReward',
  new_message: 'inbox.labelMessage',
  support_reply: 'inbox.labelMessage',
  cart_reminder: 'inbox.labelReminder',
  reorder_reminder: 'inbox.labelReminder',
  campaign: 'inbox.labelOffer',
  courier_accepted: 'inbox.labelParcel',
  courier_picked_up: 'inbox.labelParcel',
  courier_delivered: 'inbox.labelParcel',
  courier_problem: 'inbox.labelParcel',
  courier_cancelled: 'inbox.labelParcel',
};

export function inboxCopyKeys(m: InboxMessage): InboxCopyKeys {
  return {
    // An unrecognised event gets the generic label rather than a raw i18n key.
    titleKey: EVENT_LABELS[m.event] ?? 'inbox.labelGeneric',
    detailKey: EVENT_DETAILS[m.event],
    literalBody: m.event === 'campaign' ? m.customBody || undefined : undefined,
  };
}

// Use the exact same allow-list and chat/support fallbacks as native taps.
export function inboxRoute(m: InboxMessage): string | null {
  return routeForNotification({ event: m.event, route: m.route, orderId: m.orderId });
}

/**
 * Can this row be tapped at all?
 *
 * The spec asks that "expired order actions degrade safely". A message whose order
 * has since been deleted resolves to no route, and a row that navigates nowhere
 * must not look tappable — a dead press reads as the app being broken.
 */
export function isInboxRowTappable(m: InboxMessage): boolean {
  return inboxRoute(m) !== null;
}

/** Unread = never read IN THE INBOX. Deliberately not `openedAt`, which is push-tap
 *  attribution: tapping a push does not mean the customer read it in the list, and
 *  conflating them would silently mark things read the customer never opened. */
export function isUnread(m: InboxMessage): boolean {
  return !m.readAt;
}
