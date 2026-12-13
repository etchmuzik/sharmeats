'use client';

import { useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

import type { OpsOrder } from '@/lib/types';
import { useOpsLanguage } from '@/lib/opsLanguage';

const reasons = {
  expired_unanswered: 'Offer expired without a response. Check whether this order needs another driver.',
  no_token: 'No registered device. The driver can see the offer in the driver app.',
  retry_pending: 'Push failed. A retry is pending while the offer remains open.',
  push_failed: 'Push attempts failed. Check the driver app or reassign the order.',
  push_suppressed: 'Push was suppressed. The in-app offer is available until expiry.',
  unconfirmed: 'No push confirmation yet. Check the driver app before the offer expires.',
};

type OfferIssue = { deadline: string | null; offer_id: string; order_code: string; driver_name: string; issue: keyof typeof reasons };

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
const events: Record<string, [string, string]> = {
  new_offer: ['Driver offer', 'عرض للسائق'],
  order_placed_merchant: ['New kitchen order', 'طلب جديد للمطعم'],
  order_cancelled_merchant: ['Kitchen cancellation notice', 'إشعار إلغاء للمطعم'],
  order_ready_pickup: ['Ready for pickup', 'جاهز للاستلام'],
  order_cancelled_driver: ['Driver cancellation notice', 'إشعار إلغاء للسائق'],
  driver_assigned: ['Driver assigned', 'تم تعيين السائق'],
  order_accepted: ['Order accepted', 'تم قبول الطلب'],
  order_ready: ['Order ready', 'الطلب جاهز'],
  order_picked_up: ['Order picked up', 'استلم السائق الطلب'],
  order_out_for_delivery: ['Out for delivery', 'في الطريق'],
  order_delivered: ['Delivered', 'تم التوصيل'],
  order_cancelled: ['Order cancelled', 'تم إلغاء الطلب'],
  order_rejected: ['Order declined', 'تم رفض الطلب'],
  order_item_decision: ['Customer decision needed', 'مطلوب قرار العميل'],
  customer_handoff_request: ['Customer handoff request', 'طلب تواصل مع العميل للتسليم'],
  merchant_handoff_request: ['Kitchen pickup request', 'طلب تواصل مع المطعم للاستلام'],
  driver_handoff_update: ['Handoff update for driver', 'تحديث للسائق بشأن التسليم'],
};

function fallback(event: string, ar: boolean) {
  if (event === 'order_item_decision') return ar
    ? 'اطلب من العميل مراجعة التغيير في التطبيق. انتظر قراره قبل المتابعة.'
    : 'Ask the customer to review the change in the app. Wait for their decision.';
  if (event === 'customer_handoff_request') return ar
    ? 'ساعد السائق في التواصل مع العميل لتأكيد نقطة التسليم.'
    : 'Help the driver reach the customer and confirm the meeting point.';
  if (event.endsWith('_merchant') || event === 'merchant_handoff_request') return ar
    ? 'اطلب من المطعم مراجعة الطلب في قائمة المطبخ.'
    : 'Ask kitchen staff to check their order queue.';
  if (event === 'driver_handoff_update' || event === 'order_ready_pickup' || event.endsWith('_driver')) return ar
    ? 'اطلب من السائق مراجعة المهمة الحالية في التطبيق.'
    : 'Ask the driver to check the current job in the app.';
  return ar ? 'يمكن للعميل متابعة الطلب في التطبيق.' : 'The customer can follow the order in the app.';
}

/** A local display clock only. The server decides whether a driver can accept. */
function OfferWarning({ item, arabic }: { item: OfferIssue; arabic: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  const end = item.deadline ? Date.parse(item.deadline) : NaN;
  const ticking = item.issue !== 'expired_unanswered' && end > now;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  if (item.issue !== 'expired_unanswered' && end <= now) {
    return <p>{arabic ? 'انتهى وقت العرض. راجع حالة التعيين الحالية.' : 'Offer deadline reached. Check the current assignment.'}</p>;
  }
  const seconds = Math.ceil((end - now) / 1000);
  return <>
    {ticking && <strong role="timer" className="tabular-nums">
      {arabic ? 'الوقت المتبقي للعرض' : 'Offer time left'} · <bdi>{seconds.toLocaleString(arabic ? 'ar-EG' : 'en-GB')} {arabic ? 'ث' : 's'}</bdi>
    </strong>}
    <p>{(arabic ? arabicReasons : reasons)[item.issue]}</p>
  </>;
}

type Outcomes = {
  as_of: string;
  unanswered_offers: number;
  kitchen_claimed_60s: number;
  kitchen_cases: number;
  item_decisions_on_time: number;
  item_requests: number;
  registered_drivers: number;
  eligible_drivers: number;
  registered_restaurants: number;
  active_restaurants: number;
  restaurants_missing_staff: number;
};

// Mounted only while the section is expanded. The live board polling loop
// does not refresh these aggregates or restart a pending request.
function OutcomeSummary() {
  const { arabic, label } = useOpsLanguage();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Outcomes | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data, error } = await createSupabaseBrowserClient().rpc('dispatch_notification_outcomes');
        const row = data?.[0];
        if (!active) return;
        // A partial rollout must not turn missing counts into an empty roster.
        const complete = row && Number.isFinite(Date.parse(row.as_of)) && [
          row.registered_drivers, row.eligible_drivers, row.registered_restaurants, row.active_restaurants,
          row.restaurants_missing_staff, row.unanswered_offers, row.kitchen_claimed_60s,
          row.kitchen_cases, row.item_decisions_on_time, row.item_requests,
        ].every(n => Number.isSafeInteger(n) && n >= 0);
        setResult(error || !complete ? null : row);
      } catch {
        if (active) setResult(null);
      }
    }
    void load();
    return () => { active = false; };
  }, [revision]);
  if (result === undefined) return <p role="status">{label('Loading outcomes…', 'جارٍ تحميل النتائج…')}</p>;
  const locale = arabic ? 'ar-EG' : 'en-GB';
  const number = (n: number) => n.toLocaleString(locale);
  const ratio = (n: number, total: number, empty = label('No eligible cases', 'لا توجد حالات مؤهلة')) => total > 0
    ? label(number(n) + ' of ' + number(total), number(n) + ' من ' + number(total))
    : empty;
  const metrics = (rows: [string, string][]) => <dl className="space-y-1">
    {rows.map(([name, value]) => <div key={name} className="flex flex-wrap justify-between gap-x-3">
      <dt>{name}</dt><dd className="font-semibold tabular-nums">{value}</dd>
    </div>)}
  </dl>;
  return <>
    {result ? <>
      <h3 className="mt-2 font-semibold">{label('Current push registrations', 'الأجهزة المسجّلة للتنبيهات حاليًا')}</h3>
      {metrics([
        [label('Active, verified drivers', 'السائقون النشطون المعتمدون'),
          ratio(result.registered_drivers, result.eligible_drivers, label('No active verified drivers with a linked account', 'لا يوجد سائقون نشطون ومعتمدون بحسابات مرتبطة'))],
        [label('Active restaurants', 'المطاعم النشطة'),
          ratio(result.registered_restaurants, result.active_restaurants, label('No active restaurants', 'لا توجد مطاعم نشطة'))],
        [label('Active restaurants without linked, unblocked staff', 'مطاعم نشطة بلا حساب موظف مرتبط وغير محظور'),
          number(result.restaurants_missing_staff)],
      ])}
      <p>{label(
        'Each driver or restaurant counts once with a device registered in the correct app. Blocked accounts are excluded. Registration does not confirm delivery.',
        'يُحتسب كل سائق أو مطعم مرة واحدة عند تسجيل جهاز في التطبيق المخصص له. تُستبعد الحسابات المحظورة. التسجيل لا يؤكد وصول التنبيه.',
      )}</p>
      {result.eligible_drivers > 0 && result.registered_drivers === 0 && <p className="mt-2 font-semibold">{label(
        'Ask drivers to sign in to the driver app, allow notifications and check offers in the app.',
        'اطلب من السائقين تسجيل الدخول إلى تطبيق السائق، والسماح بالتنبيهات ومتابعة العروض داخل التطبيق.',
      )}</p>}
      {result.restaurants_missing_staff > 0 && <p className="mt-2 font-semibold">{label(
        'Link an unblocked staff account to each unstaffed restaurant first.',
        'اربط أولًا حساب موظف غير محظور بكل مطعم ليس له حساب مرتبط.',
      )}</p>}
      {result.active_restaurants > result.restaurants_missing_staff && result.registered_restaurants === 0 && <p className="mt-2 font-semibold">{label(
        'Ask linked staff to sign in to the restaurant app, allow notifications and monitor the order queue.',
        'اطلب من الموظفين المرتبطين بالمطاعم تسجيل الدخول إلى تطبيق المطعم، والسماح بالتنبيهات ومتابعة قائمة الطلبات.',
      )}</p>}
      <h3 className="mt-3 font-semibold">{label('Outcomes in the last 24 hours', 'النتائج خلال آخر ٢٤ ساعة')}</h3>
      {metrics([
        [label('Driver offers that expired unanswered', 'عروض السائقين التي انتهت دون رد'), number(result.unanswered_offers)],
        [label('Kitchen cases claimed within 60 seconds', 'حالات المطاعم التي استلمها الفريق خلال ٦٠ ثانية'), ratio(result.kitchen_claimed_60s, result.kitchen_cases)],
        [label('Item requests answered by customers before the deadline', 'قرارات العملاء قبل انتهاء مهلة تعديل الصنف'), ratio(result.item_decisions_on_time, result.item_requests)],
      ])}
      <p className="mt-2">{label(
        'Kitchen cases count from opening, after 60 seconds. Offers and item requests count by deadline. Requests withdrawn early are excluded.',
        'تُحتسب حالات المطاعم بعد مرور ٦٠ ثانية على فتحها. تُحتسب عروض السائقين وطلبات التعديل حسب موعد انتهاء المهلة، وتُستبعد الطلبات المسحوبة مبكرًا.',
      )}</p>
      <time dateTime={result.as_of}>{label('Updated at ', 'آخر تحديث ')}{new Date(result.as_of).toLocaleTimeString(locale, {
        hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo',
      })}{label(' Cairo time', ' بتوقيت القاهرة')}</time>
    </> : <p role="status">{label('Outcomes unavailable.', 'النتائج غير متاحة.')}</p>}
    <button type="button" className="underline p-2" onClick={() => { setResult(undefined); setRevision(r => r + 1); }}>
      {label('Refresh outcomes', 'تحديث النتائج')}
    </button>
  </>;
}

export function OfferNotificationIssues({ onFind, orders }: { onFind: (code: string) => void; orders: OpsOrder[] }) {
  const { arabic, label } = useOpsLanguage();
  const eventName = (key: string) => events[key]?.[arabic ? 1 : 0] ?? key.replaceAll('_', ' ');
  const transport = (key: string) => (arabic ? arabicStates : states)[key] ?? key;
  const find = (code: string) => <button className="underline font-semibold" onClick={() => onFind(code)}><bdi>{code}</bdi></button>;
  const [issues, setIssues] = useState<OfferIssue[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [expanded, setExpanded] = useState(false);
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
          setExpanded(false);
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
        if (active) { setFailed(true); setExpanded(false); setAuthorized(false); }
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
  // The history includes closed orders and superseded notices. Only offer
  // follow-up for active work and keep expired notices in read-only history.
  const active = new Map(orders.map(order => [order.short_code, order.status]));
  const unresolved = notices.filter((item) => {
    if (item.event === 'new_offer' || !['failed','no_token','no_recipient','unconfirmed','retry_pending'].includes(item.transport)) return false;
    const status = active.get(item.order_code);
    if (!status) return false;
    if (item.event === 'order_placed_merchant') return status === 'placed';
    if (item.event === 'order_ready_pickup') return status === 'ready';
    if (item.event === 'order_accepted') return status === 'accepted' || status === 'preparing';
    if (['order_ready', 'order_picked_up', 'order_out_for_delivery'].includes(item.event)) return item.event === 'order_' + status;
    return true;
  });
  return (
    <section id="delivery-notifications" className="board-panel notice-panel" aria-label={label('Delivery notifications','تنبيهات التوصيل')}>
      {(issues.length > 0 || unresolved.length > 0) && <h2>{label('Delivery notifications','تنبيهات التوصيل')}</h2>}
      {!failed && !loaded && <p>{label('Checking delivery notifications…','جارٍ فحص التنبيهات…')}</p>}
      {!failed && loaded && issues.length === 0 && notices.length === 0 && <p>{label('No delivery notifications need follow-up.', 'لا توجد تنبيهات توصيل تحتاج متابعة.')}</p>}
      {failed && <p role="status">{label('Notification status is unavailable. Retrying automatically.', 'حالة التنبيهات غير متاحة. نعيد المحاولة تلقائيًا.')}</p>}
      {issues.map((item) => (
        <article className="order-ticket" key={item.offer_id}>
          <span className="ticket-code"><bdi>{item.order_code}</bdi></span>
          <h3>{item.driver_name}</h3>
          <OfferWarning item={item} arabic={arabic} />
          <button className="underline py-2" onClick={() => onFind(item.order_code)}>
            {label('Find order', 'البحث عن الطلب')}
          </button>
        </article>
      ))}
      {unresolved.map((item) => (
        <article className="order-ticket" key={item.message_id}>
          <strong>{find(item.order_code)} · {eventName(item.event)}</strong>
          <p>{transport(item.transport)} · {item.transport === 'no_recipient' ? label('Review order ownership and staffing.', 'راجع المسؤولين عن الطلب.') : fallback(item.event, arabic)}</p>
        </article>
      ))}
      <details onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary>{label('Device registrations and 24-hour outcomes', 'تسجيل الأجهزة ونتائج آخر ٢٤ ساعة')}</summary>
        {expanded && <OutcomeSummary />}
      </details>
      {notices.length > 0 && <details>
        <summary>{label('Recent notification activity','نشاط التنبيهات الأخير')} ({notices.length})</summary>
        <p>{label('Latest 100 messages and unresolved failures from the past 24 hours. A foreground app can confirm receipt. A tap records an open.', 'آخر ١٠٠ رسالة وحالات الفشل المعلقة خلال ٢٤ ساعة. يؤكد التطبيق الاستلام عند تشغيله ويُسجّل الفتح عند الضغط.')}</p>
        <ul>{notices.map((item) => <li key={item.message_id}>
          <bdi>{item.order_code}</bdi> · {eventName(item.event)} · {transport(item.transport)}
        </li>)}</ul>
      </details>}
    </section>
  );
}
