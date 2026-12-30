/**
 * Driver in-app chat data layer. Backed by the `order_messages` table + RPCs
 * (mig 067): send_order_message, mark_order_thread_read, my_unread_message_count.
 * RLS lets any order party (customer / assigned driver / restaurant staff)
 * read+write, so the driver reads and writes the same thread the customer sees.
 *
 * The open screen stays in step through @sharmeats/order-chat, as in the customer
 * and restaurant apps.
 */
import { whenSignedIn } from '@sharmeats/order-chat';
import { getSupabase } from './supabase';

/** A single chat message on an order thread. */
export interface OrderMessage {
  id: string;
  order_id: string;
  sender_id: string;
  sender_role: 'customer' | 'driver' | 'merchant_staff' | 'restaurant' | 'dispatcher' | 'admin';
  body: string;
  created_at: string;
  read_at: string | null;
}

/** Normalize a raw order_messages row into an OrderMessage. */
function toMessage(row: Record<string, unknown> | null): OrderMessage | null {
  if (!row) return null;
  return {
    id: row.id as string,
    order_id: row.order_id as string,
    sender_id: row.sender_id as string,
    sender_role: row.sender_role as OrderMessage['sender_role'],
    body: String(row.body ?? ''),
    created_at: row.created_at as string,
    read_at: (row.read_at as string | null) ?? null,
  };
}

const MESSAGE_SELECT = 'id, order_id, sender_id, sender_role, body, created_at, read_at';

/** All messages on an order thread, oldest first. */
export async function list(orderId: string): Promise<OrderMessage[]> {
  const { data, error } = await getSupabase()
    .from('order_messages')
    .select(MESSAGE_SELECT)
    .eq('order_id', orderId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? [])
    .map((r) => toMessage(r as Record<string, unknown>))
    .filter((m): m is OrderMessage => m !== null);
}

/**
 * Send a message on the order thread. Goes through send_order_message so the
 * server stamps sender_id/sender_role from auth.uid() (the driver can't spoof
 * another party). Returns the stored row, so it shows even while live updates
 * are down. Repeating clientId after a lost answer returns the same message.
 */
export async function send(orderId: string, body: string, clientId: string): Promise<OrderMessage | null> {
  const trimmed = body.trim();
  if (!trimmed) return null;
  const { data, error } = await getSupabase().rpc('send_order_message', {
    p_order_id: orderId,
    p_body: trimmed,
    p_client_id: clientId,
  });
  if (error) throw error;
  // The RPC may return the inserted row (single object) or nothing; be lenient.
  const row = Array.isArray(data) ? data[0] : data;
  return toMessage((row as Record<string, unknown> | null) ?? null);
}

/** Add rows to a thread once each, oldest first. */
export function mergeMessages(current: OrderMessage[], incoming: OrderMessage[]): OrderMessage[] {
  const byId = new Map(current.map((row) => [row.id, row]));
  for (const row of incoming) byId.set(row.id, row);
  // Plain comparison: a locale-aware one misplaces times without a fraction.
  return [...byId.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}

/** Mark every message in this order's thread as read for the current user. */
export async function markRead(orderId: string): Promise<void> {
  const { error } = await getSupabase().rpc('mark_order_thread_read', {
    p_order_id: orderId,
  });
  if (error) throw error;
}

/** Count of unread messages across all the current user's order threads. */
export async function unreadCount(): Promise<number> {
  const { data, error } = await getSupabase().rpc('my_unread_message_count');
  if (error) throw error;
  return typeof data === 'number' ? data : 0;
}

/**
 * Calls onChange for every new message on an order thread, and again whenever
 * live updates (re)start: supabase-js rejoins after a drop without replaying what
 * it missed. SUBSCRIBED only means the channel is joined: database changes start
 * flowing at the later `system` event, so onChange runs there as well.
 *
 * Returns an unsubscribe function.
 */
export function subscribe(orderId: string, onChange: () => void): () => void {
  const sb = getSupabase();
  const name = `order:${orderId}:messages`;
  return whenSignedIn(sb.realtime, () => {
    // supabase-js hands back an EXISTING channel if one with this name is still
    // registered, and calling .on() on an already-subscribed one throws. Drop any
    // stale same-named channel first.
    for (const existing of sb.getChannels()) {
      if (existing.topic === `realtime:${name}`) sb.removeChannel(existing);
    }
    const channel = sb
      .channel(name)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'order_messages', filter: `order_id=eq.${orderId}` },
        () => onChange(),
      )
      .on('system', {}, (event: { extension?: string; status?: string }) => {
        if (event.extension === 'postgres_changes' && event.status === 'ok') onChange();
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') onChange();
      });
    return () => { sb.removeChannel(channel); };
  });
}
