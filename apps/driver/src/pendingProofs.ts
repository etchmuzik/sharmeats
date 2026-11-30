import { getSupabase } from './supabase';
import { recordProof } from './proofOfDelivery';
import { listPendingProofs, removePendingProof } from './pendingProofStorage';

const drains = new Map<string, Promise<void>>();

/** A reconnect only sends a capture after the server confirms an actual delivery. */
export function flushPendingProofs(profileId: string): Promise<void> {
  const prior = drains.get(profileId);
  if (prior) return prior;
  const running = reconcile(profileId).finally(() => drains.delete(profileId));
  drains.set(profileId, running);
  return running;
}

async function reconcile(profileId: string) {
  const pending = await listPendingProofs(profileId);
  if (!pending.length) return;
  const client = getSupabase();
  const { data: { user }, error: authError } = await client.auth.getUser();
  if (authError) throw authError;
  if (user?.id !== profileId) return;
  const { data, error } = await client.from('order_assignments')
    .select('order_id,driver_id,drivers!inner(profile_id),orders!inner(status,assigned_driver_id)')
    .eq('drivers.profile_id', profileId).eq('status', 'accepted')
    .in('order_id', pending.map(p => p.orderId));
  if (error) throw error;
  const rows = new Map((data ?? []).map(row => [row.order_id, row]));
  let failed = false;
  for (const p of pending) {
    const row = rows.get(p.orderId);
    const order = Array.isArray(row?.orders) ? row.orders[0] : row?.orders;
    // Missing or revoked assignment does not authorize an upload. The bounded
    // local retention also covers a capture removed while another device reconnects.
    if (!order || !row || order.assigned_driver_id !== row.driver_id || order.status !== 'delivered') continue;
    try {
      await recordProof(p.orderId, p.uri, p.capturedAt, p.mime, p.size, profileId);
      await removePendingProof(profileId, p.orderId, p.capturedAt);
    } catch {
      failed = true; // One failing capture must not prevent settling another one.
    }
  }
  if (failed) throw new Error('A delivery photo still awaits confirmation');
}
