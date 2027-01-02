'use client';

import { useEffect, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { dispatchOfferAt, groupDispatchExceptions, type DispatchExceptionRow, type DispatchOffer } from '@/lib/dispatch';
import { purchaseAllowsOffer, purchaseStatus, type PurchaseSnapshot } from '@/lib/dispatchQueue';
import { kitchenPhone, reviewFragment } from '@/lib/dispatchReview';
import { hasErrorMarker } from '@/lib/displayError';
import { readLimit, readWithin } from '../../../../packages/dashboard-reads';
import { useToast } from './Toast';
import { ItemRefund } from './ItemRefund';
import { DeliveryPhotoReview } from './DeliveryPhotoReview';
import type { OpsOrder } from '@/lib/types';

interface OpsIssue {
  order_id: string;
  episode: number;
  reasons: string[];
  opened_at: string;
  response_due_at: string;
  owner_name: string | null;
  ownership: 'mine' | 'team' | 'colleague';
  admin_override: boolean;
  short_code: string;
  restaurant_name: string;
  status: string;
}
export interface OpsEvent {
  source: 'exception' | 'order' | 'handoff' | 'delivery_photo';
  event: string;
  happened_at: string;
  actor: string | null;
}

const reasons: Record<string, [string, string]> = {
  delivery_photo_missing: ['Required delivery photo missing', 'صورة إثبات التسليم المطلوبة غير موجودة'],
  restaurant_closed: ['Driver reported the kitchen closed', 'أبلغ السائق أن المطبخ مغلق'],
  customer_unreachable: ['Driver could not reach the customer', 'تعذّر على السائق التواصل مع العميل'],
  item_recovery_expired: ['Customer decision overdue', 'انتهت مهلة قرار العميل'],
  item_cancelled: ['Customer cancelled after an unavailable item', 'ألغى العميل الطلب لعدم توفر صنف'],
  item_refund_review: ['Cancelled prepaid order awaits refund', 'طلب مدفوع ملغى ينتظر رد المبلغ'],
  kitchen_start_overdue: ['Kitchen has not confirmed preparation started', 'لم يؤكد المطبخ بدء التحضير'],
  kitchen_ready_overdue: ['Kitchen has not confirmed pickup readiness', 'لم يؤكد المطبخ أن الطلب جاهز للاستلام'],
  restaurant_confirmation: ['Restaurant has not confirmed the order', 'لم يؤكد المطعم الطلب'],
  undispatched: ['No driver assigned', 'لم يتعيّن سائق'],
  offer_churn: ['Repeated offers without acceptance', 'عروض متكررة بلا قبول'],
  stale_offer: ['Offer unanswered past its deadline', 'انتهت مهلة الرد على العرض'],
};
const recoverySteps: Record<string, [string, string]> = {
  delivery_photo_missing: ['The delivery was recorded. Ask the assigned driver to reconnect and open the driver app to upload the saved photo.', 'تم تسجيل التسليم. اطلب من السائق المعيّن الاتصال بالإنترنت وفتح تطبيق السائق لرفع الصورة المحفوظة.'],
  restaurant_closed: ['Contact the kitchen and driver. Pickup stays on hold until the assigned driver confirms contact.', 'تواصل مع المطبخ والسائق. يظل الاستلام معلقًا حتى يؤكد السائق المعيّن استعادة التواصل.'],
  item_refund_review: ['An admin can review the full card refund for this cancelled order.', 'يمكن لمسؤول النظام مراجعة رد دفعة البطاقة بالكامل لهذا الطلب الملغى.'],
  item_recovery_expired: ['Contact the customer and kitchen. The order stays on hold until a decision is recorded.', 'تواصل مع العميل والمطعم. يظل الطلب معلقًا حتى تسجيل القرار.'],
  customer_unreachable: ['Help the customer and assigned driver reconnect. The driver must then complete the usual delivery proof.', 'ساعد العميل والسائق المعيّن على التواصل. بعد ذلك يُتمّ السائق إثبات التسليم المعتاد.'],
  restaurant_confirmation: ['Ask the restaurant to confirm or decline the order in its queue.', 'اطلب من المطعم تأكيد الطلب أو رفضه من قائمة طلباته.'],
  kitchen_start_overdue: ['Contact the kitchen. Ask staff to open this ticket and confirm when they start preparing the food.', 'تواصل مع المطبخ واطلب من الفريق فتح هذا الطلب وتأكيد بدء التحضير عند البدء فعليًا.'],
  kitchen_ready_overdue: ['Check with the kitchen. Staff can mark the ticket ready once the food is packed for pickup.', 'تواصل مع المطبخ. يمكن للفريق تأكيد جاهزية الطلب بعد تجهيزه وتغليفه للاستلام.'],
};
const states: Record<string, [string, string]> = {
  uploaded_photo_verified: ['Uploaded delivery photo verified', 'تم التحقق من صورة التسليم المرفوعة'],
  customer_confirmation: ['Independent customer confirmation recorded', 'سُجّل تأكيد مستقل من العميل'],
  reception_confirmation: ['Independent reception confirmation recorded', 'سُجّل تأكيد مستقل من موظف الاستقبال'],
  restaurant_closed: reasons.restaurant_closed,
  customer_unreachable: reasons.customer_unreachable,
  handoff_available: ['Recipient confirmed availability', 'أكد الطرف المعني إمكانية المقابلة'],
  handoff_need_help: ['Dispatch help requested', 'طُلبت مساعدة فريق التوزيع'],
  handoff_contact_restored: ['Driver confirmed contact', 'أكد السائق استعادة التواصل'],
  offered: ['Offered', 'بانتظار الرد'],
  accepted: ['Accepted', 'مقبول'],
  expired: ['Expired', 'انتهت المهلة'],
  rejected: ['Declined', 'مرفوض'],
  reassigned: ['Reassigned', 'أعيد تعيينه'],
  completed: ['Completed', 'مكتمل'],
  opened: ['Dispatch review opened', 'فُتحت مراجعة التوزيع'],
  conditions_changed: ['Reason updated', 'تم تحديث السبب'],
  claimed: ['Claimed', 'تم استلام المتابعة'],
  released: ['Returned to dispatch team', 'أُعيدت المتابعة لفريق التوزيع'],
  recovered: ['Recovered automatically', 'عولجت المشكلة تلقائيًا'],
  resolved: ['Recovery verified', 'تم التحقق من الحل'],
  placed: ['Placed', 'تم الطلب'],
  preparing: ['Preparing', 'قيد التحضير'],
  ready: ['Ready', 'جاهز'],
  picked_up: ['Picked up', 'تم الاستلام'],
  out_for_delivery: ['Out for delivery', 'في الطريق'],
  delivered: ['Delivered', 'تم التوصيل'],
  cancelled: ['Cancelled', 'أُلغي الطلب'],
  merchant_staff: ['Restaurant', 'المطعم'],
  dispatcher: ['Dispatcher', 'مسؤول التوزيع'],
  admin: ['Admin', 'الإدارة'],
  customer: ['Customer', 'العميل'],
  driver: ['Driver', 'السائق'],
};


export function historyLabel(value: string, arabic: boolean) {
  return states[value]?.[arabic ? 1 : 0] ?? value;
}

/** Only the confirmed owner sees a call action, avoiding two dispatchers calling at once. */
function KitchenCall({ restaurantId, arabic }: { restaurantId: string; arabic: boolean }) {
  const [phone, setPhone] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let active = true;
    const read = async () => {
      try {
        const { data, error } = await createSupabaseBrowserClient().from('restaurants')
          .select('phone').eq('id', restaurantId).maybeSingle();
        if (active) setPhone(error ? null : kitchenPhone(data?.phone));
      } catch {
        if (active) setPhone(null);
      }
    };
    void read();
    return () => { active = false; };
  }, [restaurantId]);
  if (phone === undefined) return null;
  return phone
    ? <a className="assign-button" href={'tel:' + phone}>{arabic ? 'اتصل بالمطعم' : 'Call kitchen'} <bdi>{phone}</bdi></a>
    : <span>{arabic ? 'رقم المطعم غير متاح. راجع بيانات المطعم.' : 'Kitchen number unavailable. Check the restaurant listing.'}</span>;
}

export function DispatchExceptions({
  pendingOffers = {},
  purchases,
  orders,
  driverName,
  select,
  arabic,
  refreshKey,
}: {
  pendingOffers?: Record<string, unknown>;
  purchases?: PurchaseSnapshot | null;
  orders: OpsOrder[];
  driverName: (id: string) => string;
  select: (orderId: string, previousOfferId: string | null) => void;
  arabic: boolean;
  refreshKey: number;
}) {
  const sb = createSupabaseBrowserClient();
  const { toast } = useToast();
  const [issues, setIssues] = useState<OpsIssue[] | null>(null);
  const [events, setEvents] = useState<OpsEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<DispatchExceptionRow[]>([]);
  const [report, setReport] = useState<'loading' | 'ready' | 'error'>('loading');
  const [open, setOpen] = useState<string | null>(null);
  const [offers, setOffers] = useState<DispatchOffer[]>([]);
  const [history, setHistory] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  const [linked, setLinked] = useState('');
  useEffect(() => {
    const follow = () => setLinked(reviewFragment(window.location.hash));
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  const linkedOpen = !!linked && issues?.some(issue => linked === '#review-' + issue.order_id + '-' + issue.episode);
  useEffect(() => {
    if (linkedOpen) document.getElementById(linked.slice(1))?.focus();
  }, [linked, linkedOpen]);
  useEffect(() => {
    let active = true;
    let reading = false;
    let failures = 0;
    async function sync() {
      if (reading || document.visibilityState === 'hidden') return;
      reading = true;
      try {
        // Every later check waits for this one, so it must end even when no answer comes.
        const [summary, timeline, audit] = await readWithin(readLimit(failures), () => Promise.all([
          sb.rpc('order_ops_exception_queue'),
          open
            ? sb
                .from('order_assignments')
                .select('id,status,driver_id,assigned_at,offer_expires_at')
                .eq('order_id', open)
                .order('assigned_at', { ascending: false })
                .limit(20)
            : Promise.resolve(null),
          open ? sb.rpc('order_ops_exception_history', { p_order_id: open }) : Promise.resolve(null),
        ]));
        if (!active) return;
        const legacy = summary.error?.code === 'PGRST202';
        if (legacy) {
          const fallback = await readWithin(readLimit(failures), () => sb.rpc('dispatch_stuck_report'));
          if (!active) return;
          setIssues(null);
          if (fallback.error) setReport('error');
          else {
            setRows(fallback.data ?? []);
            setReport('ready');
          }
        } else if (summary.error) {
          setReport('error');
        } else {
          setIssues(summary.data ?? []);
          setReport('ready');
        }
        if (timeline?.error || (!legacy && audit?.error)) setHistory('error');
        else if (timeline) {
          setOffers(timeline.data ?? []);
          setEvents(audit?.data ?? []);
          setHistory('ready');
        }
        failures = 0;
      } catch {
        failures++;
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
  const time = (iso: string) =>
    new Intl.DateTimeFormat(arabic ? 'ar-EG' : 'en-GB', {
      timeZone: 'Africa/Cairo',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  const groups =
    issues !== null
      ? issues.map((issue) => ({
          issue,
          order: orders.find((order) => order.id === issue.order_id),
          orderId: issue.order_id,
          reasons: issue.reasons,
          code: issue.short_code,
          restaurant: issue.restaurant_name,
          age: Math.max(0, Math.floor((Date.now() - Date.parse(issue.opened_at)) / 60_000)),
        }))
      : groupDispatchExceptions(rows).flatMap((group) => {
          const order = orders.find((o) => o.id === group.orderId && o.fulfillment_type === 'platform');
          return order
            ? [
                {
                  issue: null,
                  order,
                  orderId: order.id,
                  reasons: group.reasons,
                  code: order.short_code,
                  restaurant: order.restaurant_name,
                  age: group.age,
                },
              ]
            : [];
        });
  async function manage(issue: OpsIssue, action: 'claim' | 'release' | 'resolve') {
    if (busy) return;
    setBusy(true);
    try {
      const { error } = await sb.rpc('manage_order_ops_exception', {
        p_order_id: issue.order_id,
        p_episode: issue.episode,
        p_action: action,
      });
      if (error) throw error;
      toast(
        action === 'claim'
          ? text('You own this review.', 'أنت المسؤول عن المتابعة.')
          : action === 'release'
            ? text('Returned to the dispatch team.', 'أُعيدت المتابعة لفريق التوزيع.')
            : text('Recovery confirmed.', 'تم التحقق من الحل.'),
        'success',
      );
    } catch (error) {
      toast(
        hasErrorMarker(error, 'RECOVERY_NOT_CONFIRMED')
          ? text(
              'Still waiting for restaurant confirmation, driver acceptance, or a final order status.',
              'لا يزال الطلب بانتظار تأكيد المطعم أو قبول السائق أو تسجيل حالة نهائية.',
            )
          : text(
              'The review may have changed. Check the refreshed queue.',
              'ربما تغيّرت حالة المتابعة. راجع القائمة بعد تحديثها.',
            ),
        'error',
      );
    } finally {
      setBusy(false);
      setRetry((value) => value + 1);
    }
  }
  const missingReview = linked && report === 'ready' && issues !== null && !linkedOpen;
  if (report === 'ready' && groups.length === 0 && !missingReview) return null;
  return (
    <section className="board-panel" aria-label={text('Dispatch exceptions', 'مشاكل التوزيع')}>
      <div className="panel-heading">
        <h2>{text('Needs dispatch review', 'يحتاج مراجعة مسؤول التوزيع')}</h2>
      </div>
      {missingReview && <p role="status" className="p-4">
        {text('This review is no longer open. Check the current queue before calling.', 'انتهت هذه المتابعة. راجع قائمة الطلبات الحالية قبل الاتصال.')}
      </p>}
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
      {groups.map(({ issue, order, orderId, code, restaurant, reasons: causes, age }) => {
        const expanded = open === orderId;
        const purchase = purchases === undefined ? 'standard' : purchaseStatus(purchases, orderId);
        const eligible = order && purchaseAllowsOffer(order, purchase);
        const awaitingPurchase = order && !eligible && ['placed', 'accepted', 'preparing', 'ready'].includes(order.status);
        const id = issue ? 'review-' + orderId + '-' + issue.episode : undefined;
        const kitchen = causes.includes('restaurant_confirmation');
        const pending = offers.find(
          (offer) => offer.status === 'offered' && offer.driver_id === order?.assigned_driver_id,
        );
        const payable =
          order && (order.payment_method === 'cash_on_delivery' || order.payment_status === 'paid');
        return (
          <article id={id} tabIndex={-1} key={id ?? orderId}
            className={id && linked === '#' + id ? 'order-ticket is-selected' : 'order-ticket'}>
            <div className="ticket-top">
              <strong className="ticket-code">{code}</strong>
              <span>
                {Math.floor(age)} {text('min', 'دقيقة')}
              </span>
            </div>
            <h3>{restaurant}</h3>
            <p>{causes.map((reason) => reasons[reason]?.[arabic ? 1 : 0] ?? reason).join(' · ')}</p>
            {issue && (
              <div>
                {causes.filter(reason => recoverySteps[reason]).map(reason => (
                  <p key={reason}>{recoverySteps[reason][arabic ? 1 : 0]}</p>
                ))}
                {awaitingPurchase && <p className="font-semibold">
                  {purchase === 'unverified'
                    ? text('Purchase status unverified. Offers paused.', 'لم يتم التحقق من الشراء. توقفت العروض مؤقتًا.')
                    : text('Waiting for purchase confirmation', 'بانتظار تأكيد الشراء')}
                  {purchases?.can_open && purchase === 'purchase_pending' && <> <a className="underline" href={`/purchase-desk/#order-${order.id}`}>
                    {text('Open purchase', 'فتح طلب الشراء')}
                  </a></>}
                </p>}
                {eligible && !causes.some(reason => recoverySteps[reason]) && <p>
                  {text('Review the offers and arrange pickup with an available driver.', 'راجع العروض ورتّب الاستلام مع سائق متاح.')}
                </p>}
                {causes.includes('delivery_photo_missing') && (issue.ownership === 'mine' || issue.admin_override) &&
                  <DeliveryPhotoReview key={orderId + issue.episode} orderId={orderId} episode={issue.episode} arabic={arabic}
                    onVerified={alternative => {
                      toast(alternative ? text('Independent confirmation recorded.', 'سُجّل التأكيد المستقل.') : text('Uploaded photo verified.', 'تم التحقق من الصورة المرفوعة.'), 'success');
                      setRetry(value => value + 1);
                    }}/>}
                {causes.includes('item_refund_review') && issue.admin_override && <ItemRefund key={orderId} orderId={orderId} arabic={arabic} />}
                <p>
                  {text('Owner', 'المسؤول')} ·{' '}
                  {issue.ownership === 'mine'
                    ? text('You', 'أنت')
                    : issue.ownership === 'colleague'
                      ? issue.owner_name || text('Another dispatcher', 'مسؤول توزيع آخر')
                      : text('Unclaimed', 'لم يستلم أحد المتابعة')}
                </p>
                <p>
                  {text('Response due', 'آخر موعد للمتابعة')} ·{' '}
                  <time dateTime={issue.response_due_at}>{time(issue.response_due_at)}</time>
                </p>
                {report === 'ready' && (
                  <div className="mt-2 flex flex-wrap items-center gap-4">
                    {kitchen && issue.ownership === 'mine' && order?.restaurant_id && issue.status === order.status && (
                      <KitchenCall key={order.restaurant_id} restaurantId={order.restaurant_id} arabic={arabic} />
                    )}
                    {issue.ownership === 'team' && (
                      <button
                        className={kitchen ? 'assign-button' : 'underline py-2'}
                        disabled={busy}
                        onClick={() => manage(issue, 'claim')}
                      >
                        {text('Claim review', 'استلام المتابعة')}
                      </button>
                    )}
                    {(issue.ownership === 'mine' ||
                      (issue.admin_override && issue.ownership === 'colleague')) && (
                      <button
                        className="underline py-2"
                        disabled={busy}
                        onClick={() => manage(issue, 'release')}
                      >
                        {text('Release review', 'إعادة المتابعة للفريق')}
                      </button>
                    )}
                    {!causes.includes('delivery_photo_missing') && (issue.ownership === 'mine' || issue.admin_override) && (
                      <button
                        className="underline py-2"
                        disabled={busy}
                        onClick={() => manage(issue, 'resolve')}
                      >
                        {text('Verify recovery', 'التحقق من الحل')}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            <button
              type="button"
              aria-expanded={expanded}
              className="underline py-2"
              onClick={() => {
                setHistory('loading');
                setOffers([]);
                setOpen(expanded ? null : orderId);
              }}
            >
              {issue
                ? text('Order and dispatch history', 'سجل الطلب والتوزيع')
                : text('Review driver offers', 'مراجعة عروض السائقين')}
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
                    {events.length > 0 && (
                      <ol aria-label={text('Order history', 'سجل الطلب')}>
                        {events.map((event, index) => (
                          <li key={index}>
                            <time dateTime={event.happened_at}>{time(event.happened_at)}</time>
                            {' · '}
                            {historyLabel(event.event, arabic)}
                            {event.actor && ' · ' + (historyLabel(event.actor, arabic))}
                          </li>
                        ))}
                      </ol>
                    )}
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
                    {report === 'ready' &&
                      order &&
                      payable &&
                      order.fulfillment_type === 'platform' &&
                      !pendingOffers[orderId] &&
                      eligible &&
                      (dispatchOfferAt(order) ?? 0) <= Date.now() &&
                      !causes.some(reason => recoverySteps[reason]) &&
                      ['placed', 'accepted', 'preparing', 'ready'].includes(order.status) &&
                      (!order.assigned_driver_id || pending) && (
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
