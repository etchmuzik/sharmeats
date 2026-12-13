/** Durable order transition events emitted by dispatch and the order history trigger. */
export const DELIVERY_NOTICE_EVENTS = new Set([
  'order_placed_merchant', 'order_cancelled_merchant', 'order_ready_pickup', 'order_cancelled_driver',
  'driver_assigned', 'order_accepted', 'order_ready', 'order_picked_up', 'order_out_for_delivery',
  'order_delivered', 'order_cancelled', 'order_rejected',
  'order_item_decision', 'customer_handoff_request', 'merchant_handoff_request', 'driver_handoff_update',
]);
