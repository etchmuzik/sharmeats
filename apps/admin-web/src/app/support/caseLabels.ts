export type InboxView = 'waiting' | 'active' | 'closed' | 'general';
export type SupportCase = {
  case_id: string | null; customer_id: string; customer_name: string | null; order_code: string | null;
  reason_code: string | null; priority: string | null; status: string | null; owner_id: string | null; owner_name: string | null;
  response_due_at: string | null; resolution_due_at: string | null; first_responded_at: string | null;
  resolution_code: string | null; resolution_note: string | null; unread: number; last_body: string | null; last_at: string;
  /** Only in the waiting view: when the customer started waiting and when a reply is due. */
  waiting_since?: string; reply_due_at?: string;
};
export const resolutions = ['explained','refunded','credited','redelivered','no_action','duplicate','unreachable'] as const;
const terms: Record<string, [string, string]> = {
  waiting: ['Waiting for a reply', 'بانتظار رد'], active: ['Open cases', 'البلاغات المفتوحة'], closed: ['Closed', 'مغلق'], general: ['General chat', 'المحادثات العامة'],
  archive: ['Resolved cases', 'البلاغات المحلولة'], urgent: ['Urgent','عاجل'], high: ['High priority','أولوية عالية'],
  normal: ['Normal priority','أولوية عادية'], low: ['Low priority','أولوية منخفضة'],
  open: ['Open','مفتوح'], waiting_customer: ['Waiting for customer','بانتظار العميل'], waiting_ops: ['Waiting for support','بانتظار الدعم'],
  resolved: ['Resolved','تم الحل'], order_late: ['Late order','تأخر الطلب'], order_wrong: ['Wrong order or item','طلب أو صنف غير صحيح'],
  order_missing_items: ['Missing items','أصناف ناقصة'], food_quality: ['Food quality','جودة الطعام'], food_safety: ['Food safety','سلامة الطعام'],
  driver: ['Driver or handoff','المندوب أو تسليم الطلب'], payment: ['Payment','الدفع'], refund: ['Refund','استرداد المبلغ'],
  app_issue: ['App issue','مشكلة في التطبيق'], account: ['Account','الحساب'], other: ['Other issue','مشكلة أخرى'],
  explained: ['Explained to customer','تم التوضيح للعميل'], refunded: ['Refund issued','تم رد المبلغ'],
  credited: ['Credit issued','تمت إضافة رصيد'], redelivered: ['Redelivered','تم التوصيل مرة أخرى'],
  no_action: ['No action needed','لا يلزم اتخاذ إجراء'], duplicate: ['Duplicate report','بلاغ مكرر'], unreachable: ['Customer unreachable','تعذّر التواصل مع العميل'],
};
export function label(key: string | null, ar: boolean) {
  return key ? terms[key]?.[ar ? 1 : 0] ?? key.replaceAll('_',' ') : '';
}
export function queueKey(row: SupportCase) { return row.case_id ?? row.customer_id; }

/** "3 h 20 min" since the customer first wrote, coarse on purpose. */
export function waitingFor(since: string, ar: boolean, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), rest = minutes % 60;
  const parts = days ? [[days, 'd', 'يوم'], [hours, 'h', 'ساعة']] : hours ? [[hours, 'h', 'ساعة'], [rest, 'min', 'دقيقة']] : [[rest, 'min', 'دقيقة']];
  return parts.filter(([n], i) => n || (i === 0)).map(([n, en, arabic]) => `${n} ${ar ? arabic : en}`).join(' ');
}
