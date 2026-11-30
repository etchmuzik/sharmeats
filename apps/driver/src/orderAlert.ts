/** Route only known rider actions and validated order IDs. The job screen rechecks the assignment. */
export function driverAlertDestination(data: Record<string, unknown> | undefined): '/home' | `/job/${string}` | null {
  if (data?.event === 'new_offer' || data?.event === 'order_cancelled_driver') return '/home';
  if (data?.event !== 'driver_handoff_update' && data?.event !== 'driver_pickup_update' && data?.event !== 'order_ready_pickup') return null;
  return typeof data.orderId === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(data.orderId)
    ? `/job/${data.orderId}` : null;
}
