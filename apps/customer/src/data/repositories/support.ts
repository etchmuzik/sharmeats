import { ordersRepo } from './orders';
import { authRepo } from './auth';
import type { OrderReport, OrderSupportCase, ReportReceipt } from '../../lib/orderSupport';
import type { OrderMessage } from '../types';

const delay = <T>(value: T, ms = 40): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

let thread: OrderMessage[] = [];
let seq = 0;

const cases = new Map<string, OrderSupportCase & { userId: string }>();
const messageCase = new Map<string, string>();
const receipts = new Map<string, { signature: string; receipt: ReportReceipt }>();

export const supportRepo = {
  async list(userId: string, caseId: string | null = null, offset = 0): Promise<OrderMessage[]> {
    const rows = thread.filter(m => (messageCase.get(m.id) ?? null) === caseId && (!caseId || m.orderId === userId));
    return delay(rows.slice(Math.max(0, rows.length - offset - 100), Math.max(0, rows.length - offset)));
  },
  async cases(userId: string, filter: { caseId?: string; orderId?: string; offset?: number }): Promise<OrderSupportCase[]> {
    return delay([...cases.values()].filter(c => c.userId === userId && (!filter.caseId || c.id === filter.caseId)
      && (!filter.orderId || c.orderId === filter.orderId)).sort((a,b) => b.lastUpdate - a.lastUpdate || b.id.localeCompare(a.id))
      .slice(filter.offset ?? 0, (filter.offset ?? 0) + 26));
  },
  async postOrderReport(report: OrderReport, requestId: string): Promise<ReportReceipt> {
    const [order, uid] = await Promise.all([ordersRepo.get(report.orderId), authRepo.currentUserId()]);
    if (!uid || order?.userId !== uid) throw new Error('ORDER_NOT_FOUND');
    const signature = JSON.stringify([order.id, report.reason, report.body, report.caseId]);
    const key = uid + ':' + requestId;
    const prior = receipts.get(key);
    if (prior) {
      if (prior.signature !== signature) throw new Error('REQUEST_CHANGED');
      return prior.receipt;
    }
    const caseKey = order.id + ':' + report.reason;
    const caseId = cases.get(caseKey)?.id ?? requestId;
    if (report.caseId && caseId !== report.caseId) throw new Error('CASE_UNAVAILABLE');
    cases.set(caseKey, { id: caseId, orderId: order.id, orderCode: order.shortCode, reason: report.reason, status: 'open', lastUpdate: Date.now(), unread: 0, userId: uid });
    const message: OrderMessage = {
      id: 's' + ++seq, orderId: uid, senderId: uid, senderRole: 'customer',
      body: '#' + order.shortCode + '\n' + report.body, createdAt: Date.now(), readAt: null,
    };
    messageCase.set(message.id, caseId);
    thread = [...thread, message];
    const receipt = { caseId, message };
    receipts.set(key, { signature, receipt });
    return receipt;
  },
  async send(body: string): Promise<OrderMessage> {
    const msg: OrderMessage = {
      id: `s${++seq}`,
      orderId: 'support',
      senderId: 'me',
      senderRole: 'customer',
      body: body.trim(),
      createdAt: Date.now(),
      readAt: null,
    };
    thread = [...thread, msg];
    return delay(msg);
  },
  async markRead(_caseId: string | null = null, _ids: string[] = []): Promise<void> {
    return delay(undefined);
  },
  async unreadCount(): Promise<number> {
    return delay(0);
  },
  subscribe(_userId: string, _refresh: () => void): () => void {
    return () => {};
  },
};
