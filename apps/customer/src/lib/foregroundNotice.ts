/** The order tracker already shows routine progress while the app is open.
 * A reply must remain easy to notice even on Android in the foreground. */
export function foregroundNotice(event: unknown) {
  const routine = typeof event === 'string' && ['order_accepted', 'driver_assigned', 'order_ready', 'order_picked_up'].includes(event);
  const needsReply = event === 'kitchen_requested' || event === 'kitchen_quoted' ||
    event === 'order_item_decision' || event === 'customer_handoff_request';
  return {
    shouldShowAlert: !routine,
    shouldShowBanner: !routine,
    shouldShowList: true,
    shouldPlaySound: needsReply || event === 'notification_test',
    shouldSetBadge: false,
  };
}
