import { getSupabase } from './supabase';
import { recordProof } from './proofOfDelivery';
import { listPendingProofs, removePendingProof } from './pendingProofStorage';

// Keep UUID filters comfortably inside common request URL limits.
const assignmentBatchSize = 40;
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
  let failed = false;
  for (let start = 0; start < pending.length; start += assignmentBatchSize) {
    const batch = pending.slice(start, start + assignmentBatchSize);
    let delivered: Set<string>;
    try {
      delivered = await deliveredAssignments(profileId, batch.map(p => p.orderId));
    } catch {
      failed = true;
      continue;
    }
    for (const p of batch) {
      if (!delivered.has(p.orderId)) continue;
      try {
        await recordProof(p.orderId, p.uri, p.capturedAt, p.mime, p.size, profileId);
        await removePendingProof(profileId, p.orderId, p.capturedAt);
      } catch {
        failed = true;
      }
    }
  }
  if (failed) throw new Error('A delivery photo still awaits confirmation');
}

async function deliveredAssignments(profileId: string, orderIds: string[]) {
  const { data, error } = await getSupabase().from('order_assignments')
    .select('order_id,driver_id,drivers!inner(profile_id),orders!inner(status,assigned_driver_id)')
    .eq('drivers.profile_id', profileId).eq('status', 'accepted')
    .in('order_id', orderIds);
  if (error) throw error;
  const confirmed = new Set<string>();
  for (const row of data ?? []) {
    const order = Array.isArray(row.orders) ? row.orders[0] : row.orders;
    if (order?.status === 'delivered' && order.assigned_driver_id === row.driver_id) confirmed.add(row.order_id);
  }
  return confirmed;
}
