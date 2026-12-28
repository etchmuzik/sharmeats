import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import type { AttemptOutcome } from './outbox.ts';
import type { CurrentRetryTarget } from './retry.ts';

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

// A cancellation or a token transfer can commit while the first worker loads
// locales and writes attempts. Reuse the same live check as exact-token retries
// just before each Expo request. Keep the original ticket order for valid tokens.
export async function currentKitchenChunk<T extends { token: string }>(
  admin: SupabaseClient, messageId: string, recipientId: string, batch: T[],
  attemptIds: ReadonlyMap<string, string | null>,
): Promise<{ current: T[]; skipped: AttemptOutcome[] }> {
  const ids = batch.map(({ token }) => {
    const id = attemptIds.get(token);
    if (!id) throw new Error('Missing kitchen alert attempt');
    return id;
  });
  const { data, error } = await admin.rpc('scoped_push_retry_targets', { p_attempt_ids: ids });
  if (error || !Array.isArray(data)) throw new Error('Kitchen alert eligibility unavailable');
  const allowed = new Map((data as CurrentRetryTarget[]).map(row => [row.attempt_id, row]));
  const skipped: AttemptOutcome[] = [];
  const current = batch.filter(({ token }, index) => {
    const attemptId = ids[index];
    const row = allowed.get(attemptId);
    if (row && row.message_id === messageId && row.user_id === recipientId && row.token === token) return true;
    skipped.push({ attemptId, status: 'permanent_failed', errorCode: 'AUDIENCE_CHANGED',
      errorDetail: 'Booking or device is no longer eligible.' });
    return false;
  });
  return { current, skipped };
}
