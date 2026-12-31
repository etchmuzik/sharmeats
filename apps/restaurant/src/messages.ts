import type { RealtimeChannel } from '@supabase/supabase-js';
import { whenSignedIn } from '@sharmeats/order-chat';
import { getSupabase } from './supabase';

/**
 * In-app order chat for the restaurant surface.
 *
 * Backed by the `order_messages` table + RPCs from migration 067. RLS lets any
 * order party (customer / assigned-driver / restaurant-staff) read and write a
 * thread, so the kitchen can reply to the customer or driver from the tablet.
 *
 * Writes go through `send_order_message` (server stamps sender_id + sender_role);
 * the client never trusts its own sender fields. Live updates arrive via
 * Realtime postgres_changes on `order_messages`, mirroring the order-queue
 * subscription pattern in orders.ts (tear down any stale same-named channel;
 * refetch the full thread on SUBSCRIBED to close the reconnect/join-window gap).
 */

export type MessageRole = 'customer' | 'driver' | 'merchant_staff' | 'restaurant' | 'dispatcher' | 'admin';

export interface OrderMessage {
  id: string;
  order_id: string;
  sender_id: string;
  sender_role: MessageRole;
  body: string;
  created_at: string;
  read_at: string | null;
}

const MESSAGE_SELECT = 'id, order_id, sender_id, sender_role, body, created_at, read_at';

/** Full message thread for an order, oldest-first (chat order). */
export async function listMessages(orderId: string): Promise<OrderMessage[]> {
  const { data, error } = await getSupabase()
    .from('order_messages')
    .select(MESSAGE_SELECT)
    .eq('order_id', orderId)
    .order('created_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as unknown as OrderMessage[];
}

/**
 * Send a message on an order thread (server stamps sender_id + sender_role) and
 * return the stored row, so it shows even while live updates are down. Repeating
 * clientId after a lost answer returns the message already stored.
 */
export async function sendMessage(orderId: string, body: string, clientId: string): Promise<OrderMessage> {
  const { data, error } = await getSupabase().rpc('send_order_message', {
    p_order_id: orderId,
    p_body: body.trim(),
    p_client_id: clientId,
  });
  if (error) throw error;
  return data as unknown as OrderMessage;
}

/** Add rows to a thread once each, oldest first. */
export function mergeMessages(current: OrderMessage[], incoming: OrderMessage[]): OrderMessage[] {
  const byId = new Map(current.map((row) => [row.id, row]));
  for (const row of incoming) byId.set(row.id, row);
  // Plain comparison: a locale-aware one misplaces times without a fraction.
  return [...byId.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}

/** Mark every message the staffer hasn't sent as read (clears the unread badge). */
export async function markThreadRead(orderId: string): Promise<void> {
  const { error } = await getSupabase().rpc('mark_order_thread_read', {
    p_order_id: orderId,
  });
  if (error) throw error;
}

/** Count of unread messages across all of this staffer's order threads. */
export async function myUnreadMessageCount(): Promise<number> {
  const { data, error } = await getSupabase().rpc('my_unread_message_count');
  if (error) throw error;
  return typeof data === 'number' ? data : 0;
}

/** The order whose chat got the newest message the kitchen hasn't read, if any. */
export async function newestUnreadThread(): Promise<string | null> {
  const { data, error } = await getSupabase().rpc('merchant_order_threads');
  if (error) throw error;
  const rows = (data ?? []) as { order_id: string; unread: number }[]; // newest first
  return rows.find((row) => row.unread > 0)?.order_id ?? null;
}

/**
 * Subscribe to new messages on an order thread. Returns an unsubscribe fn.
 * Tears down any stale same-named channel first (supabase-js reuses a channel by
 * name; calling .on() on an already-subscribed one throws), and refetches the
 * thread on (re)connect — supabase-js rejoins after a network drop but never
 * replays events emitted during the outage. SUBSCRIBED only means the channel is
 * joined: database changes start flowing at the later `system` event, so onResync
 * runs there as well.
 */
export function subscribeMessages(
  orderId: string,
  onMessage: (row: OrderMessage) => void,
  onResync?: () => void,
): () => void {
  const sb = getSupabase();
  const name = `order:${orderId}:messages`;
  return whenSignedIn(sb.realtime, () => {
    for (const existing of sb.getChannels()) {
      if (existing.topic === `realtime:${name}`) sb.removeChannel(existing);
    }
    const channel: RealtimeChannel = sb
      .channel(name)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'order_messages', filter: `order_id=eq.${orderId}` },
        (payload) => {
          const row = payload.new as OrderMessage;
          if (row?.id) onMessage(row);
        },
      )
      .on('system', {}, (event: { extension?: string; status?: string }) => {
        if (event.extension === 'postgres_changes' && event.status === 'ok') onResync?.();
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') onResync?.();
      });
    return () => { sb.removeChannel(channel); };
  });
}
