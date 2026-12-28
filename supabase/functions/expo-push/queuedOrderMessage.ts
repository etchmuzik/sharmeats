import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';

/** Only the authenticated outbox dispatcher supplies an enqueuedMessageId. */
export async function claimQueuedOrderMessage(
  admin: SupabaseClient, id: string, event: string, orderId: string | null,
): Promise<boolean> {
  const { data, error } = await admin.rpc('claim_enqueued_order_push', {
    p_id: id, p_event: event, p_order_id: orderId,
  });
  if (error) throw new Error('Unable to claim queued order notification');
  return data === true;
}

// Only the durable row can supply the audience, destination and deadline.
// The booking UUID stays in Postgres. A retry uses the same scoped token.
export async function claimKitchenAlert(admin: SupabaseClient, id: string, event: string) {
  if (!await claimQueuedOrderMessage(admin, id, event, null)) return null;
  const { data, error } = await admin.from('push_messages')
    .select('recipient_user_ids, route, expires_at').eq('id', id).single();
  if (error || !data || data.recipient_user_ids?.length !== 1 ||
      !['/kitchens/provider', '/kitchens/bookings'].includes(data.route) ||
      !Number.isFinite(Date.parse(data.expires_at))) {
    throw new Error('Invalid kitchen alert');
  }
  return {
    recipientUserIds: data.recipient_user_ids as string[],
    route: data.route as string,
    expiration: Math.floor(Date.parse(data.expires_at) / 1000),
  };
}
