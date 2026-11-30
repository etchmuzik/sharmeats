export type PhotoReviewSource = 'check_upload' | 'customer_confirmation' | 'reception_confirmation';
type Status = 'awaiting_upload' | 'photo_verified' | 'alternative_recorded';
type Rpc = (name: string, args: Record<string, string | number | null>) => PromiseLike<{ data: unknown; error: unknown }>;

function receipt(value: unknown, orderId: string): Status | null {
  if (!value || typeof value !== 'object' || !('order_id' in value) || value.order_id !== orderId || !('status' in value)) return null;
  return value.status === 'photo_verified' || value.status === 'alternative_recorded' || value.status === 'awaiting_upload' ? value.status : null;
}

export async function submitDeliveryPhotoReview(rpc: Rpc, orderId: string, episode: number, source: PhotoReviewSource, reference: string): Promise<Status> {
  try {
    const {data, error} = await rpc('review_delivery_photo_exception', {p_order_id: orderId,
      p_episode: episode, p_source: source, p_evidence_reference: source === 'check_upload' ? null : reference});
    const state = receipt(data, orderId);
    if (error || !state) throw error || new Error('Missing review receipt');
    return state;
  } catch {
    const { data, error } = await rpc('get_ops_delivery_photo_review', {p_order_id: orderId});
    const state = receipt(data, orderId);
    const differentConfirmation = source !== 'check_upload' && state === 'alternative_recorded' &&
      (!data || typeof data !== 'object' || !('alternative_source' in data) || data.alternative_source !== source ||
       !('evidence_reference' in data) || data.evidence_reference !== reference);
    if (error || !state || differentConfirmation || (source !== 'check_upload' && state === 'awaiting_upload')) {
      throw error || new Error('Review could not be confirmed');
    }
    return state;
  }
}
