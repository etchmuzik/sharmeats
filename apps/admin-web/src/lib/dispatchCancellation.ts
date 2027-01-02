import type { SupabaseClient } from '@supabase/supabase-js';
import type { OpsOrder, OrderStatus } from './types';

async function currentStatus(client: SupabaseClient, orderId: string): Promise<OrderStatus> {
  const { data, error } = await client.from('orders').select('id,status')
    .eq('id', orderId).maybeSingle<Pick<OpsOrder, 'id' | 'status'>>();
  if (error) throw error;
  if (!data || data.id !== orderId || !data.status) throw new Error('Order status is unavailable');
  return data.status;
}

/** A retry verifies the order first. A lost cancellation receipt can be recovered by reading it again. */
export async function cancelDispatchOrder(client: SupabaseClient, order: Pick<OpsOrder, 'id' | 'status'>, reason: string): Promise<OrderStatus> {
  const before = await currentStatus(client, order.id);
  if (before !== order.status || ['cancelled', 'delivered', 'rejected'].includes(before)) return before;
  try {
    const { data, error } = await client.rpc('cancel_dispatch_order', {
      p_order_id: order.id, p_expected_status: order.status, p_note: reason,
    });
    if (error) throw error;
    if (typeof data !== 'string' || !['placed', 'accepted', 'preparing', 'ready', 'picked_up',
      'out_for_delivery', 'delivered', 'cancelled', 'rejected'].includes(data)) throw new Error('Missing cancellation receipt');
    return data as OrderStatus;
  } catch (error) {
    const after = await currentStatus(client, order.id);
    if (after === before) throw error;
    return after;
  }
}
