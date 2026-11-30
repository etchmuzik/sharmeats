import { isOrderSupportReason } from '../../lib/orderSupport';
import { getSupabase } from './client';
import type { OrderReport, OrderSupportCase, ReportReceipt } from '../../lib/orderSupport';
import type { OrderMessage } from '../types';

interface SupportRow {
  id: string;
  user_id: string;
  from_support: boolean;
  author_id: string | null;
  body: string;
  created_at: string;
  read_at: string | null;
}

// Reuse the OrderMessage shape; senderRole is 'admin' for support, 'customer' for the user.
const rowToMessage = (r: SupportRow): OrderMessage => ({
  id: r.id,
  orderId: r.user_id, // support threads are keyed by user, not order
  senderId: r.author_id ?? r.user_id,
  senderRole: r.from_support ? 'admin' : 'customer',
  body: r.body,
  createdAt: new Date(r.created_at).getTime(),
  readAt: r.read_at ? new Date(r.read_at).getTime() : null,
});

let subscription = 0;

export const supportRepoSupabase = {
  async list(_userId: string, caseId: string | null = null, offset = 0): Promise<OrderMessage[]> {
    const { data, error } = await getSupabase().rpc('my_support_conversation', { p_case_id: caseId })
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + 99);
    if (error) throw error;
    return (data ?? []).map((r: SupportRow) => rowToMessage(r)).reverse();
  },

  async cases(_userId: string, filter: { caseId?: string; orderId?: string; offset?: number }): Promise<OrderSupportCase[]> {
    const { data, error } = await getSupabase().rpc('my_order_support_cases', {
      p_case_id: filter.caseId ?? null, p_order_id: filter.orderId ?? null, p_offset: filter.offset ?? 0,
    });
    if (error) throw error;
    type CaseRow = { id: string; order_id: string; order_code: string; reason_code: string; status: string; last_message_at: string; unread: number };
    return (data ?? []).map((r: CaseRow) => ({
      id: r.id, orderId: r.order_id, orderCode: r.order_code, reason: isOrderSupportReason(r.reason_code) ? r.reason_code : null,
      status: r.status, lastUpdate: Date.parse(r.last_message_at), unread: r.unread,
    }));
  },

  async postOrderReport(report: OrderReport, requestId: string): Promise<ReportReceipt> {
    const { data, error } = await getSupabase().rpc('post_order_support_report', {
      p_order_id: report.orderId, p_reason_code: report.reason, p_message: report.body,
      p_request_id: requestId, p_case_id: report.caseId ?? null,
    }).single<SupportRow & { case_id: string | null }>();
    if (error) throw error;
    if (!data?.case_id || !data?.id) throw new Error('MISSING_RECEIPT');
    return { caseId: data.case_id, message: rowToMessage(data as SupportRow) };
  },

  async send(body: string): Promise<OrderMessage> {
    const { data, error } = await getSupabase().rpc('send_support_message', { p_body: body });
    if (error) throw error;
    return rowToMessage(data as SupportRow);
  },

  async markRead(caseId: string | null = null, ids: string[] = []): Promise<void> {
    if (!ids.length) return;
    const { error } = await getSupabase().rpc('mark_my_support_messages_read', { p_case_id: caseId, p_message_ids: ids });
    if (error) throw error;
  },

  async unreadCount(): Promise<number> {
    const { data, error } = await getSupabase().rpc('my_support_unread_count');
    if (error) throw error;
    return typeof data === 'number' ? data : 0;
  },

  subscribe(userId: string, refresh: () => void): () => void {
    const sb = getSupabase();
    const channel = sb.channel('support:' + userId + ':' + ++subscription)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'support_messages', filter: 'user_id=eq.' + userId }, refresh)
      .subscribe(status => { if (status === 'SUBSCRIBED') refresh(); });
    return () => { void sb.removeChannel(channel); };
  },
};
