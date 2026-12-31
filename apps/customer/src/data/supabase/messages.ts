import { whenSignedIn } from '@sharmeats/order-chat';
import { getSupabase } from './client';
import type { MessageSenderRole, OrderMessage } from '../types';

interface MessageRow {
  id: string;
  order_id: string;
  sender_id: string;
  sender_role: MessageSenderRole;
  body: string;
  created_at: string;
  read_at: string | null;
}

const rowToMessage = (r: MessageRow): OrderMessage => ({
  id: r.id,
  orderId: r.order_id,
  senderId: r.sender_id,
  senderRole: r.sender_role,
  body: r.body,
  createdAt: new Date(r.created_at).getTime(),
  readAt: r.read_at ? new Date(r.read_at).getTime() : null,
});

export const messagesRepoSupabase = {
  /** Full thread for an order, oldest first. */
  async list(orderId: string): Promise<OrderMessage[]> {
    const { data, error } = await getSupabase()
      .from('order_messages')
      .select('*')
      .eq('order_id', orderId)
      .order('created_at', { ascending: true });
    if (error) throw error;
    return (data ?? []).map((r) => rowToMessage(r as MessageRow));
  },

  /**
   * Send a message; server stamps the sender's role. Returns the created row.
   * Repeating clientId after a lost answer returns the message already stored.
   */
  async send(orderId: string, body: string, clientId: string): Promise<OrderMessage> {
    const { data, error } = await getSupabase().rpc('send_order_message', {
      p_order_id: orderId,
      p_body: body,
      p_client_id: clientId,
    });
    if (error) throw error;
    return rowToMessage(data as MessageRow);
  },

  /** Mark all inbound messages on this thread as read (clears unread badge). */
  async markRead(orderId: string): Promise<void> {
    const { error } = await getSupabase().rpc('mark_order_thread_read', { p_order_id: orderId });
    if (error) throw error;
  },

  /** Total unread inbound messages across the caller's threads. */
  async unreadCount(): Promise<number> {
    const { data, error } = await getSupabase().rpc('my_unread_message_count');
    if (error) throw error;
    return typeof data === 'number' ? data : 0;
  },

  /**
   * Subscribe to new messages on an order thread (Realtime postgres_changes).
   * Mirrors ordersRepoSupabase.subscribe: tears down any stale same-named
   * channel first, and refetches on (re)connect so no message is missed during
   * a network drop. SUBSCRIBED only means the channel is joined: database changes
   * start flowing at the later `system` event, so it refetches there as well.
   */
  subscribe(orderId: string, cb: (m: OrderMessage) => void): () => void {
    const sb = getSupabase();
    const name = `order:${orderId}:messages`;
    const refetch = () => {
      sb.from('order_messages')
        .select('*')
        .eq('order_id', orderId)
        .order('created_at', { ascending: true })
        .then(({ data }) => {
          for (const r of data ?? []) cb(rowToMessage(r as MessageRow));
        });
    };
    return whenSignedIn(sb.realtime, () => {
      for (const existing of sb.getChannels()) {
        if (existing.topic === `realtime:${name}`) sb.removeChannel(existing);
      }
      const channel = sb
        .channel(name)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'order_messages', filter: `order_id=eq.${orderId}` },
          (payload) => {
            cb(rowToMessage(payload.new as MessageRow));
          },
        )
        .on('system', {}, (event: { extension?: string; status?: string }) => {
          if (event.extension === 'postgres_changes' && event.status === 'ok') refetch();
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED') refetch();
        });
      return () => { sb.removeChannel(channel); };
    });
  },
};
