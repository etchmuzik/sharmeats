'use client';

import { useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

import { useOpsLanguage } from '@/lib/opsLanguage';

const reasons = {
  expired_unanswered: 'Offer expired without a response. Check whether this order needs another driver.',
  no_token: 'No registered device. The driver can see the offer in the driver app.',
  retry_pending: 'Push failed. A retry is pending while the offer remains open.',
  push_failed: 'Push attempts failed. Check the driver app or reassign the order.',
  push_suppressed: 'Push was suppressed. The in-app offer is available until expiry.',
  unconfirmed: 'No push confirmation yet. Check the driver app before the offer expires.',
};

type OfferIssue = { offer_id: string; order_code: string; driver_name: string; issue: keyof typeof reasons };

const states: Record<string,string> = {
  opened: 'Opened on device', app_received: 'Received in app', provider_accepted: 'Accepted by APNs or FCM', expo_accepted: 'Accepted by Expo',
  pending: 'Queued', unconfirmed: 'Provider response pending', retry_pending: 'Retry pending',
  no_recipient: 'No linked recipient', no_token: 'No registered device', failed: 'Push failed', expired: 'Expired or superseded', opted_out: 'Preference respected',
};
type Notice = { message_id: string; order_code: string; event: string; transport: string };
const arabicReasons: Record<keyof typeof reasons, string> = {
  expired_unanswered: 'انتهت مهلة العرض دون رد. تحقّق من حاجة الطلب إلى سائق آخر.',
  no_token: 'لا يوجد جهاز مسجّل. يمكن للسائق رؤية العرض في التطبيق.',
  retry_pending: 'تعذّر إرسال التنبيه. ستُعاد المحاولة ما دام العرض متاحًا.',
  push_failed: 'فشلت محاولات التنبيه. تحقّق من تطبيق السائق أو أعد التوزيع.',
  push_suppressed: 'لم يُرسل التنبيه. العرض متاح في التطبيق حتى انتهاء المهلة.',
  unconfirmed: 'لم يتأكد وصول التنبيه. تحقّق من تطبيق السائق قبل انتهاء المهلة.',
};
const arabicStates: Record<string, string> = {
  opened:'فُتح على الجهاز', app_received:'وصل للتطبيق', provider_accepted:'قبله مزود الخدمة', expo_accepted:'قبله Expo',
  pending:'في الانتظار', unconfirmed:'بانتظار رد المزود', retry_pending:'بانتظار إعادة المحاولة', no_recipient:'لا يوجد مستلم',
  no_token:'لا يوجد جهاز مسجّل', failed:'فشل الإرسال', expired:'انتهى أو استُبدل', opted_out:'التنبيهات معطلة حسب التفضيلات',
};
function audience(event: string, ar: boolean) {
  if (event.endsWith('_merchant')) return ar ? 'قائمة طلبات المطعم' : 'Merchant order queue';
  if (event === 'new_offer' || event === 'order_ready_pickup' || event.endsWith('_driver')) return ar ? 'تطبيق السائق' : 'Driver app';
  return ar ? 'متابعة طلب العميل' : 'Customer order tracker';
}

export function OfferNotificationIssues({ onFind }: { onFind: (code: string) => void }) {
  const { arabic, label } = useOpsLanguage();
  const transport = (key: string) => (arabic ? arabicStates : states)[key] ?? key;
  const find = (code: string) => <button className="underline font-semibold" onClick={() => onFind(code)}><bdi>{code}</bdi></button>;
  const [issues, setIssues] = useState<OfferIssue[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  useEffect(() => {
    const db = createSupabaseBrowserClient();
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        const grant = await db.rpc('ops_can', { p_capability: 'dispatch_orders' });
        if (!active) return;
        setAuthorized(grant.data === true && !grant.error);
        if (grant.error || grant.data !== true) {
          setIssues([]);
          setNotices([]);
          return;
        }
        const [offers, statuses] = await Promise.all([
          db.rpc('dispatch_offer_notification_issues'), db.rpc('dispatch_delivery_notice_status'),
        ]);
        if (active) {
          setLoaded(true);
          setFailed(Boolean(offers.error || statuses.error));
          setIssues(offers.error ? [] : (offers.data ?? []) as OfferIssue[]);
          setNotices(statuses.error ? [] : (statuses.data ?? []) as Notice[]);
        }
      } catch {
        if (active) { setFailed(true); setAuthorized(false); }
      } finally {
        pending = false;
      }
    };
    void refresh();
    const timer = setInterval(refresh, 10_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  if (!authorized) return null;
  const unresolved = notices.filter((item) => ['failed','no_token','no_recipient','unconfirmed','retry_pending'].includes(item.transport));
  return (
    <section id="delivery-notifications" className="board-panel notice-panel" aria-label={label('Delivery notifications','تنبيهات التوصيل')}>
      {(issues.length > 0 || unresolved.length > 0) && <h2>{label('Delivery notifications','تنبيهات التوصيل')}</h2>}
      {!failed && !loaded && <p>{label('Checking delivery notifications…','جارٍ فحص التنبيهات…')}</p>}
      {!failed && loaded && issues.length === 0 && notices.length === 0 && <p>{label('No delivery notifications need follow-up.', 'لا توجد تنبيهات توصيل تحتاج متابعة.')}</p>}
      {failed && <p role="status">{label('Notification status is unavailable. Retrying automatically.', 'حالة التنبيهات غير متاحة. نعيد المحاولة تلقائيًا.')}</p>}
      {issues.map((item) => (
        <article className="order-ticket" key={item.offer_id}>
          <span className="ticket-code">{find(item.order_code)}</span>
          <h3>{item.driver_name}</h3>
          <p>{(arabic ? arabicReasons : reasons)[item.issue]}</p>
        </article>
      ))}
      {unresolved.filter((item) => item.event !== 'new_offer').map((item) => (
        <article className="order-ticket" key={item.message_id}>
          <strong>{find(item.order_code)} · {item.event.replaceAll('_',' ')}</strong>
          <p>{transport(item.transport)} · {item.transport === 'no_recipient' ? label('Review order ownership and staffing.', 'راجع المسؤولين عن الطلب.') : label('In-app fallback', 'المتابعة داخل التطبيق') + ' · ' + audience(item.event, arabic)}</p>
        </article>
      ))}
      {notices.length > 0 && <details>
        <summary>{label('Recent notification activity','نشاط التنبيهات الأخير')} ({notices.length})</summary>
        <p>{label('Latest 100 messages and unresolved failures from the past 24 hours. A foreground app can confirm receipt. A tap records an open.', 'آخر ١٠٠ رسالة وحالات الفشل المعلقة خلال ٢٤ ساعة. يؤكد التطبيق الاستلام عند تشغيله ويُسجّل الفتح عند الضغط.')}</p>
        <ul>{notices.map((item) => <li key={item.message_id}>
          {find(item.order_code)} · {item.event.replaceAll('_',' ')} · {transport(item.transport)}
        </li>)}</ul>
      </details>}
    </section>
  );
}
