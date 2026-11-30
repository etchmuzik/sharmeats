import type { SupabaseClient } from '@supabase/supabase-js';

export type RefundReview = { state: 'ready' | 'pending' | 'refunded' | 'unavailable'; amount?: number };

export async function readItemRefund(sb: SupabaseClient, orderId: string): Promise<RefundReview> {
    const [order, claim] = await Promise.all([
      sb.rpc('get_order_item_recovery', { p_order_id: orderId }),
      sb.from('order_refunds').select('status').eq('order_id', orderId).in('status',['requested','succeeded']).maybeSingle(),
    ]);
    if (order.error || claim.error) throw order.error ?? claim.error;
    if (order.data?.refund_status === 'refunded') return { state: 'refunded' };
    if (order.data?.status === 'cancelled' && order.data.refund_status === 'processing') return { state: 'pending' };
    if (order.data?.status !== 'cancelled' || order.data?.refund_status !== 'review_required') return { state: 'unavailable' };
    if (claim.data) return { state: 'pending' };
    return { state: 'ready', amount: order.data.order_total_egp };
  }

export async function confirmItemRefund(sb: SupabaseClient, orderId: string, expected: number | undefined) {
  const latest = await readItemRefund(sb, orderId);
  if (latest.state !== 'ready' || latest.amount !== expected) return { review:latest, error:null };
  const assurance = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assurance.error || assurance.data?.currentLevel !== 'aal2') return { review:latest, error:'mfa' as const };
  const { error } = await sb.functions.invoke('paymob-refund', { body: { orderId, reason:'Order cancelled after an item became unavailable' } });
  const after = await readItemRefund(sb, orderId);
  return { review:after, error:error && after.state==='ready' ? 'write' as const : null };
}
