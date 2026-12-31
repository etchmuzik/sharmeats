/** Durable order transition events emitted by dispatch and the order history trigger. */
export const DELIVERY_NOTICE_EVENTS = new Set([
  'order_placed_merchant', 'order_cancelled_merchant', 'order_ready_pickup', 'order_cancelled_driver',
  'driver_assigned', 'order_accepted', 'order_ready', 'order_picked_up', 'order_out_for_delivery',
  'order_delivered', 'order_cancelled', 'order_rejected',
  'order_item_decision', 'customer_handoff_request', 'merchant_handoff_request', 'driver_handoff_update',
]);

/** The Android channel created by each app is also the channel the user
 * controls in system settings. Reuse it on fresh and retried deliveries. */
export function alertPresentation(event: string): {
  channelId?: 'offers' | 'orders' | 'default';
  priority?: 'high';
} {
  switch (event) {
    case 'kitchen_requested':
    case 'kitchen_quoted':
    case 'order_item_decision':
    case 'customer_handoff_request':
    case 'courier_accepted':
    case 'courier_problem':
    case 'courier_cancelled':
      return { channelId: 'default', priority: 'high' };
    case 'merchant_ticket_update':
    case 'merchant_handoff_request':
    case 'order_placed_merchant':
      return { channelId: 'orders', priority: 'high' };
    case 'order_cancelled_merchant':
      return { channelId: 'orders' };
    case 'new_offer':
    case 'courier_offer':
    case 'courier_cancelled_driver':
    case 'driver_pickup_update':
    case 'driver_handoff_update':
      return { channelId: 'offers', priority: 'high' };
    case 'order_ready_pickup':
    case 'order_cancelled_driver':
      return { channelId: 'offers' };
    default:
      return {};
  }
}
