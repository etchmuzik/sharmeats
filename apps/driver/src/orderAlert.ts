/** Route only known rider actions and validated order IDs. The job screen rechecks the assignment. */
export function driverAlertDestination(data: Record<string, unknown> | undefined): '/home' | '/tier' | '/history' | '/kyc' | `/job/${string}` | null {
  if (data?.event === 'tier_promoted' && data.route === '/tier') return '/tier';
  if ((data?.event === 'settlement_paid' || data?.event === 'settlement_finalized') && data.route === '/history') return '/history';
  if (data?.event === 'kyc_approved' || data?.event === 'kyc_rejected') return '/kyc';
  if (data?.event === 'new_offer' || data?.event === 'order_cancelled_driver' || data?.event === 'courier_offer' || data?.event === 'courier_cancelled_driver') return '/home';
  if (data?.event !== 'new_message' && data?.event !== 'driver_handoff_update' && data?.event !== 'driver_pickup_update' && data?.event !== 'order_ready_pickup') return null;
  if (typeof data.orderId !== 'string' || !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(data.orderId)) return null;
  return data.event === 'new_message' ? `/job/${data.orderId}/chat` : `/job/${data.orderId}`;
}
