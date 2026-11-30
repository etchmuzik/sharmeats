import { ordersRepo } from './orders';
import { authRepo } from './auth';
import type { OrderReport, ReportReceipt } from '../../lib/orderSupport';
import type { OrderMessage } from '../types';

const delay = <T>(value: T, ms = 40): Promise<T> =>
  new Promise((resolve) => setTimeout(() => resolve(value), ms));

let thread: OrderMessage[] = [];
let seq = 0;

const cases = new Map<string, string>();
const receipts = new Map<string, { signature: string; receipt: ReportReceipt }>();

export const supportRepo = {
  async list(_userId: string): Promise<OrderMessage[]> {
    return delay(thread);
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
    const caseId = cases.get(caseKey) ?? 'case-' + requestId;
    if (report.caseId && caseId !== report.caseId) throw new Error('CASE_UNAVAILABLE');
    cases.set(caseKey, caseId);
    const message: OrderMessage = {
      id: 's' + ++seq, orderId: uid, senderId: uid, senderRole: 'customer',
      body: '#' + order.shortCode + '\n' + report.body, createdAt: Date.now(), readAt: null,
    };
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
  async markRead(): Promise<void> {
    return delay(undefined);
  },
  async unreadCount(): Promise<number> {
    return delay(0);
  },
  subscribe(_userId: string, _cb: (m: OrderMessage) => void): () => void {
    return () => {};
  },
};
