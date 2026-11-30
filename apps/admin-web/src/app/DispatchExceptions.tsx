'use client';

import { useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { groupDispatchExceptions, type DispatchExceptionRow, type DispatchOffer } from '@/lib/dispatch';
import type { OpsOrder } from '@/lib/types';

const reasons: Record<string, [string, string]> = {
  undispatched: ['No driver assigned', 'لم يتعيّن سائق'],
  offer_churn: ['Repeated offers without acceptance', 'عروض متكررة بلا قبول'],
  stale_offer: ['Offer unanswered past its deadline', 'انتهت مهلة الرد على العرض'],
};
const states: Record<string, [string, string]> = {
  offered: ['Offered', 'بانتظار الرد'],
  accepted: ['Accepted', 'مقبول'],
  expired: ['Expired', 'انتهت المهلة'],
  rejected: ['Declined', 'مرفوض'],
  reassigned: ['Reassigned', 'أعيد تعيينه'],
  completed: ['Completed', 'مكتمل'],
};

export function DispatchExceptions({
  orders,
  driverName,
  select,
  arabic,
  refreshKey,
}: {
  orders: OpsOrder[];
  driverName: (id: string) => string;
  select: (orderId: string, previousOfferId: string | null) => void;
  arabic: boolean;
  refreshKey: number;
}) {
  const sb = createSupabaseBrowserClient();
  const [rows, setRows] = useState<DispatchExceptionRow[]>([]);
  const [report, setReport] = useState<'loading' | 'ready' | 'error'>('loading');
  const [open, setOpen] = useState<string | null>(null);
  const [offers, setOffers] = useState<DispatchOffer[]>([]);
  const [history, setHistory] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    let reading = false;
    async function sync() {
      if (reading || document.visibilityState === 'hidden') return;
      reading = true;
      try {
        const [summary, timeline] = await Promise.all([
          sb.rpc('dispatch_stuck_report'),
          open
            ? sb
                .from('order_assignments')
                .select('id,status,driver_id,assigned_at,offer_expires_at')
                .eq('order_id', open)
                .order('assigned_at', { ascending: false })
                .limit(20)
            : Promise.resolve(null),
        ]);
        if (!active) return;
        if (summary.error) setReport('error');
        else {
          setRows(summary.data ?? []);
          setReport('ready');
        }
        if (timeline?.error) setHistory('error');
        else if (timeline) {
          setOffers(timeline.data ?? []);
          setHistory('ready');
        }
      } catch {
        if (active) {
          setReport('error');
          setHistory('error');
        }
      } finally {
        reading = false;
      }
    }
    void sync();
    const timer = setInterval(sync, 20_000);
    window.addEventListener('online', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('online', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [sb, open, retry, refreshKey]);

  const text = (en: string, ar: string) => (arabic ? ar : en);
  const groups = groupDispatchExceptions(rows).flatMap((group) => {
    const order = orders.find((o) => o.id === group.orderId && o.fulfillment_type === 'platform');
    return order ? [{ group, order }] : [];
  });
  if (report === 'ready' && groups.length === 0) return null;
  return (
    <section className="board-panel" aria-label={text('Dispatch exceptions', 'مشاكل التوزيع')}>
      <div className="panel-heading">
        <h2>{text('Needs dispatch review', 'يحتاج مراجعة مسؤول التوزيع')}</h2>
      </div>
      {report === 'loading' && (
        <p role="status" className="p-4">
          {text('Checking delayed orders…', 'جارٍ فحص الطلبات المتأخرة…')}
        </p>
      )}
      {report === 'error' && (
        <p role="status" className="p-4">
          {text('Delayed orders could not be verified.', 'تعذّر تحديث الطلبات المتأخرة.')}{' '}
          <button className="underline" onClick={() => setRetry(retry + 1)}>
            {text('Retry', 'إعادة المحاولة')}
          </button>
        </p>
      )}
      {groups.map(({ group, order }) => {
        const expanded = open === order.id;
        const pending = offers.find(
          (offer) => offer.status === 'offered' && offer.driver_id === order.assigned_driver_id,
        );
        const payable = order.payment_method === 'cash_on_delivery' || order.payment_status === 'paid';
        return (
          <article className="order-ticket" key={order.id}>
            <div className="ticket-top">
              <strong className="ticket-code">{order.short_code}</strong>
              <span>
                {Math.floor(group.age)} {text('min', 'دقيقة')}
              </span>
            </div>
            <h3>{order.restaurant_name}</h3>
            <p>{group.reasons.map((reason) => reasons[reason]?.[arabic ? 1 : 0] ?? reason).join(' · ')}</p>
            <button
              type="button"
              aria-expanded={expanded}
              className="underline py-2"
              onClick={() => {
                setHistory('loading');
                setOffers([]);
                setOpen(expanded ? null : order.id);
              }}
            >
              {text('Review driver offers', 'مراجعة عروض السائقين')}
            </button>
            {expanded && (
              <div>
                {history === 'loading' && (
                  <p role="status">{text('Loading offers…', 'جارٍ تحميل العروض…')}</p>
                )}
                {history === 'error' && (
                  <button className="underline" onClick={() => setRetry(retry + 1)}>
                    {text('Retry offer history', 'إعادة تحميل سجل العروض')}
                  </button>
                )}
                {history === 'ready' && (
                  <>
                    {offers.length ? (
                      <ol>
                        {offers.map((offer) => (
                          <li key={offer.id}>
                            <time dateTime={offer.assigned_at}>
                              {new Date(offer.assigned_at).toLocaleTimeString(arabic ? 'ar-EG' : 'en-GB', {
                                timeZone: 'Africa/Cairo',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </time>
                            {' · '}
                            {driverName(offer.driver_id)}
                            {' · '}
                            {states[offer.status]?.[arabic ? 1 : 0] ?? offer.status}
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p>{text('No offer has been sent.', 'لم يُرسل أي عرض بعد.')}</p>
                    )}
                    {report === 'ready' && payable && (!order.assigned_driver_id || pending) && (
                      <button
                        className="assign-button mt-2"
                        onClick={() => select(order.id, pending?.id ?? null)}
                      >
                        {pending
                          ? text('Offer to another driver', 'إرسال العرض لسائق آخر')
                          : text('Choose a driver', 'اختيار سائق')}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
