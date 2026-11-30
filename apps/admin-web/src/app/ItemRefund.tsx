'use client';

import { useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

import { readItemRefund, confirmItemRefund, type RefundReview } from '@/lib/itemRefund';

export function ItemRefund({ orderId, arabic }: { orderId: string; arabic: boolean }) {
  const [review, setReview] = useState<RefundReview | null>(null);
  const [error, setError] = useState<'read' | 'write' | 'mfa' | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const text = (en: string, ar: string) => arabic ? ar : en;
  const button = 'assign-button mt-2';
  async function check(submit: boolean) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try {
      const sb = createSupabaseBrowserClient();
      if (submit) {
        const result = await confirmItemRefund(sb, orderId, review?.amount);
        setReview(result.review); setError(result.error);
      } else setReview(await readItemRefund(sb, orderId));
    } catch {
      setError(submit ? 'write' : 'read');
      setReview(null);
    } finally { lock.current = false; setBusy(false); }
  }
  return <div>
    {error && <p role="alert">{error === 'mfa' ? text('Verify your admin session with MFA and review again.', 'أكّد جلسة الإدارة بالمصادقة متعددة العوامل وأعد المراجعة.') :
      text('Could not confirm the refund. Check its status again.', 'تعذر تأكيد رد المبلغ. تحقق من حالته مرة أخرى.')}</p>}
    {review?.state === 'refunded' ? <p role="status">{text('Full refund verified.', 'تم التحقق من رد المبلغ بالكامل.')}</p> :
     review?.state === 'unavailable' ? <p>{text('This order has no outstanding full refund.', 'لا توجد عملية رد مبلغ معلقة لهذا الطلب.')}</p> :
     review?.state === 'ready' && !error ? <>
       <p>{text('Refund the full card payment', 'رد دفعة البطاقة بالكامل')} · {review.amount} {text('EGP', 'ج.م.')}</p>
       <button className={button} disabled={busy} onClick={() => check(true)}>{text('Confirm full refund', 'تأكيد رد المبلغ بالكامل')}</button>
       <button className={button} disabled={busy} onClick={() => setReview(null)}>{text('Close', 'إغلاق')}</button>
     </> : <>
       {review?.state === 'pending' && <p role="status">{text('A refund request already exists. Verify its provider outcome before taking further action.', 'يوجد طلب رد مبلغ بالفعل. تحقّق من نتيجته لدى مزود الدفع قبل اتخاذ إجراء آخر.')}</p>}
       <button className={button} disabled={busy} onClick={() => check(false)}>{text('Review card refund', 'مراجعة رد مبلغ البطاقة')}</button>
     </>}
  </div>;
}
