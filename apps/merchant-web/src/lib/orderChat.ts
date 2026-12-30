import type { SupabaseClient } from '@supabase/supabase-js';
import { whenSignedIn } from '@sharmeats/order-chat';
import { uniqueRealtimeChannelName } from './webState';

export interface ChatMessage {
  id: string;
  order_id: string;
  sender_id: string | null;
  sender_role: string;
  body: string;
  created_at: string;
}

/** Counts and times for one order's chat. The list never carries what was written. */
export interface ChatThread {
  order_id: string;
  restaurant_id: string;
  short_code: string | null;
  order_status: string;
  unread: number;
  last_message_at: string;
}

export async function loadThreads(client: SupabaseClient): Promise<ChatThread[]> {
  const { data, error } = await client.rpc('merchant_order_threads');
  if (error || !Array.isArray(data)) throw error ?? new Error('Chats unavailable');
  return data as ChatThread[];
}

export async function listMessages(client: SupabaseClient, orderId: string): Promise<ChatMessage[]> {
  const { data, error } = await client.from('order_messages')
    .select('id, order_id, sender_id, sender_role, body, created_at')
    .eq('order_id', orderId).order('created_at', { ascending: true });
  if (error || !Array.isArray(data)) throw error ?? new Error('Chat unavailable');
  return data as ChatMessage[];
}

/** Repeating clientId after a lost answer returns the message already stored. */
export async function sendMessage(client: SupabaseClient, orderId: string, body: string, clientId: string): Promise<ChatMessage> {
  const { data, error } = await client.rpc('send_order_message', { p_order_id: orderId, p_body: body, p_client_id: clientId });
  if (error || !data) throw error ?? new Error('Missing chat receipt');
  return data as ChatMessage;
}

export async function markRead(client: SupabaseClient, orderId: string): Promise<void> {
  const { error } = await client.rpc('mark_order_thread_read', { p_order_id: orderId });
  if (error) throw error;
}

export function mergeMessages(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map(row => [row.id, row]));
  for (const row of incoming) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}

/** Orders whose unread count went up since the last look, so the bell rings once per arrival. */
export function newlyUnread(before: ChatThread[] | null, now: ChatThread[]): ChatThread[] {
  if (!before) return [];
  const known = new Map(before.map(row => [row.order_id, row]));
  return now.filter(row => {
    const old = known.get(row.order_id);
    return row.unread > 0 && (!old || row.unread > old.unread || (old.unread > 0 && row.last_message_at > old.last_message_at));
  });
}

/**
 * Calls onChange for every chat message this login may see. Joining only means
 * the channel is open: database changes start at the later `system` event, so a
 * message sent in between is picked up by calling onChange there as well.
 */
export function watchMessages(client: SupabaseClient, onChange: (orderId?: string) => void): () => void {
  return whenSignedIn(client.realtime, () => {
    const channel = client.channel(uniqueRealtimeChannelName('merchant:chat'))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'order_messages' },
        payload => onChange((payload.new as ChatMessage).order_id))
      .on('system', {}, (event: { extension?: string; status?: string }) => {
        if (event.extension === 'postgres_changes' && event.status === 'ok') onChange();
      })
      .subscribe(status => { if (status === 'SUBSCRIBED') onChange(); });
    return () => { void client.removeChannel(channel); };
  });
}
