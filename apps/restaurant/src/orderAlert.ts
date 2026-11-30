/** The push service supplies its order reference in data.orderId. */
export function merchantAlertOrderId(data: Record<string, unknown> | undefined): string | null {
  if (typeof data?.event !== 'string' || !['order_placed_merchant', 'order_cancelled_merchant', 'merchant_ticket_update', 'merchant_handoff_request', 'new_message', 'low_rating'].includes(data.event)) return null;
  if (typeof data.orderId !== 'string') return null;
  return /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(data.orderId)
    ? data.orderId : null;
}

export function merchantAlertDestination(data: Record<string, unknown> | undefined): '/kyc' | `/order/${string}` | null {
  if (data?.event === 'kyc_approved' || data?.event === 'kyc_rejected') return '/kyc';
  const id = merchantAlertOrderId(data);
  if (!id) return null;
  return data?.event === 'new_message' ? `/order/${id}/chat` : `/order/${id}`;
}
