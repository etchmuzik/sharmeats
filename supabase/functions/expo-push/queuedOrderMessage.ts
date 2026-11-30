import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';

/** Only the authenticated outbox dispatcher supplies an enqueuedMessageId. */
export async function claimQueuedOrderMessage(
  admin: SupabaseClient, id: string, event: string, orderId: string,
): Promise<boolean> {
  const { data, error } = await admin.rpc('claim_enqueued_order_push', {
    p_id: id, p_event: event, p_order_id: orderId,
  });
  if (error) throw new Error('Unable to claim queued order notification');
  return data === true;
}
