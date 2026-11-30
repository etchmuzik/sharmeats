'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { recordQueueSnapshot } from '@/lib/sentry';
import { cancelDispatchOrder } from '@/lib/dispatchCancellation';
import type { OpsDriver, OpsOrder } from '@/lib/types';
import {
  DEFAULT_MAX_PING_AGE_SECONDS,
  dispatchOfferAt,
  isDispatchable,
  isPingStale,
  lastSeenLabel,
} from '@/lib/dispatch';
import { Icon, type IconName } from './Icon';
import { useToast } from './Toast';
import { DispatchExceptions } from './DispatchExceptions';
import { useDispatchOffers } from './useDispatchOffers';
import { realtimeStatusAction, uniqueRealtimeChannelName } from '@/lib/webState';

/**
 * Fixed reasons for an admin cancellation. These land in `cancel_reason` on the
 * order (via advance_order_status' p_note) so ops has a consistent audit trail
 * instead of the free-text-in-the-SQL-editor path founders used before.
 */
const CANCEL_REASONS = [
  'Restaurant closed',
  'Out of stock',
  'Customer request',
  'No driver available',
  'Duplicate order',
  'Other',
] as const;
type CancelReason = (typeof CANCEL_REASONS)[number];

/**
 * Manual dispatch board (+ live ops).
 *
 * Left: orders that need a platform driver (fulfillment_type='platform',
 * not yet assigned, in preparing/ready/accepted). Right: online drivers.
 * Click an order then a driver to assign_driver. Realtime keeps both live.
 *
 * Self-delivery orders never appear here — they're the merchant's to deliver.
 * When dispatch_mode flips to 'auto', this becomes a monitoring view.
 */
export function DispatchBoard({
  operatorId,
  initialOrders,
  initialDrivers,
  maxPingAgeSeconds = DEFAULT_MAX_PING_AGE_SECONDS,
}: {
  operatorId: string;
  initialOrders: OpsOrder[];
  initialDrivers: OpsDriver[];
  /**
   * From platform_settings.dispatch_max_ping_age_seconds, so this board and
   * nearest_drivers (migration 201) apply the same window. Falls back to the
   * migration's default when the row cannot be read.
   */
  maxPingAgeSeconds?: number;
}) {
  const rosterHeading = useRef<HTMLHeadingElement>(null);
  const supabase = createSupabaseBrowserClient();
  const { toast } = useToast();
  const [orders, setOrders] = useState<OpsOrder[]>(initialOrders);
  const [drivers, setDrivers] = useState<OpsDriver[]>(initialDrivers);
  const [realtimeState, setRealtimeState] = useState<
    'connecting' | 'connected' | 'reconnecting' | 'polling' | 'offline' | 'error'
  >('connecting');
  const [realtimeRetryKey, setRealtimeRetryKey] = useState(0);
  const [selectedOrder, setSelectedOrder] = useState<string | null>(null);
  const [previousOffer, setPreviousOffer] = useState<string|null>(null);
  const [arabic, setArabic] = useState(false);
  useEffect(() => {
    setArabic(localStorage.getItem('dispatch-language') === 'ar');
  }, []);
  const label = useCallback((en: string, ar: string) => arabic ? ar : en, [arabic]);
  const refreshAfterOffer = useCallback(() => setRealtimeRetryKey(key => key + 1), []);
  const offers = useDispatchOffers(supabase, operatorId, label, refreshAfterOffer);
  // Order pending cancellation confirmation (id), and whether the RPC is in flight.
  const [cancelling, setCancelling] = useState<OpsOrder | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const cancelInFlight = useRef(false);
  // Shared clock for the elapsed-since-placed chips on the needs-a-driver list —
  // one 60s interval for the whole board, not one per card.
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Realtime: orders + driver status.
  useEffect(() => {
    let active = true;
    setRealtimeState(navigator.onLine ? 'connecting' : 'offline');
    let connected = false;
    let verified = false;
    let reading = false;
    let readAgain = false;
    let channelClosed = false;
    const orderUpdates = new Map<string, OpsOrder | null>();
    const driverUpdates = new Map<string, OpsDriver | null>();
    function applyUpdates<T extends {id: string}>(rows: T[], changes: Map<string,T|null>): T[] {
      const merged = new Map(rows.map((row) => [row.id,row]));
      for (const [id,row] of changes) {
        if (row) merged.set(id,row);
        else merged.delete(id);
      }
      return [...merged.values()];
    }
    async function refresh() {
      if (!active || !navigator.onLine || document.visibilityState === 'hidden') return;
      if (reading) {
        // A subscription may have joined after the in-flight snapshot was taken.
        readAgain = true;
        return;
      }
      reading = true;
      const startedAt = document.visibilityState === 'visible' ? performance.now() : null;
      orderUpdates.clear();
      driverUpdates.clear();
      try {
        const [snapshot, roster] = await Promise.all([
          supabase.from('orders').select(
            'id, short_code, restaurant_id, restaurant_name, status, payment_method, payment_status, fulfillment_type, total_egp, delivery_fee_egp, assigned_driver_id, rider, zone, address_snapshot, placed_at, eta_at, scheduled_for, sla_minutes',
          ).not('status','in','(delivered,cancelled,rejected)').order('placed_at',{ascending:true}),
          supabase.from('drivers').select('id, name, phone, vehicle, status, is_verified, is_active, rating, home_zone, last_ping_at')
            .eq('is_active',true).order('status',{ascending:true}),
        ]);
        if (!active) return;
        if (snapshot.error || roster.error) throw snapshot.error ?? roster.error;
        setOrders(applyUpdates((snapshot.data ?? []) as OpsOrder[],orderUpdates)
          .sort((a,b) => a.placed_at.localeCompare(b.placed_at)));
        setDrivers(applyUpdates((roster.data ?? []) as OpsDriver[],driverUpdates));
        verified = true;
        setRealtimeState(navigator.onLine ? (connected ? 'connected' : 'polling') : 'offline');
        recordQueueSnapshot(startedAt, 'success');
      } catch {
        if (!active) return;
        verified = false;
        setRealtimeState(navigator.onLine ? 'error' : 'offline');
        recordQueueSnapshot(startedAt, 'failure');
      } finally {
        reading = false;
        if (readAgain) {
          readAgain = false;
          void refresh();
        }
      }
    }
    const ch = supabase.channel(uniqueRealtimeChannelName('ops:board'))
      .on('postgres_changes', {event:'*',schema:'public',table:'orders'}, (event) => {
        if (!active) return;
        const row = event.new as OpsOrder;
        const id = row.id ?? (event.old as { id?: string }).id;
        if (!id) return;
        const next = event.eventType === 'DELETE' || ['delivered','cancelled','rejected'].includes(row.status) ? null : row;
        if (reading) orderUpdates.set(id,next);
        setOrders((prev) => applyUpdates(prev,new Map([[id,next]])).sort((a,b) => a.placed_at.localeCompare(b.placed_at)));
      })
      .on('postgres_changes', {event:'*',schema:'public',table:'drivers'}, (event) => {
        if (!active) return;
        const row = event.new as OpsDriver;
        const id = row.id ?? (event.old as { id?: string }).id;
        if (!id) return;
        const next = event.eventType !== 'DELETE' && row.is_active ? row : null;
        if (reading) driverUpdates.set(id,next);
        setDrivers((prev) => applyUpdates(prev,new Map([[id,next]])));
      })
      .subscribe((status) => {
        if (!active) return;
        const action = realtimeStatusAction(status);
        if (action === 'none') return;
        connected = action === 'resync';
        if (connected) channelClosed = false;
        if (action === 'closed') channelClosed = true;
        if (!connected) setRealtimeState(navigator.onLine ? 'reconnecting' : 'offline');
        void refresh();
      });
    function recover() {
      if (!active || !navigator.onLine || document.visibilityState === 'hidden') return;
      if (channelClosed) {
        channelClosed = false;
        setRealtimeRetryKey(key => key + 1);
      } else {
        void refresh();
      }
    }
    function onOffline() {
      connected = false;
      verified = false;
      channelClosed = true;
      setRealtimeState('offline');
    }
    void refresh();
    const retry = setInterval(() => { if (!connected || !verified) recover(); },15_000);
    window.addEventListener('online', recover);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', recover);
    return () => {
      active = false;
      clearInterval(retry);
      window.removeEventListener('online', recover);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', recover);
      void supabase.removeChannel(ch);
    };
  }, [supabase, realtimeRetryKey]);

  const { needsDispatch, upcoming } = useMemo(() => {
    const needsDispatch: OpsOrder[] = [];
    const upcoming: { order: OpsOrder; opensAt: number }[] = [];
    for (const order of orders) {
      if (order.fulfillment_type !== 'platform' || order.assigned_driver_id ||
        !['placed', 'accepted', 'preparing', 'ready'].includes(order.status)) continue;
      const opensAt = dispatchOfferAt(order);
      if (opensAt !== null && opensAt > nowMs) upcoming.push({ order, opensAt });
      else needsDispatch.push(order);
    }
    upcoming.sort((a, b) => a.opensAt - b.opensAt);
    return { needsDispatch, upcoming };
  }, [orders, nowMs]);
  const firstUpcoming = upcoming[0]?.opensAt;
  useEffect(() => {
    if (!firstUpcoming || !Number.isFinite(firstUpcoming)) return;
    const remaining = firstUpcoming - Date.now();
    // The shared minute clock handles later windows. Open the next one at the exact boundary.
    if (remaining > 60_000) return;
    const timer = window.setTimeout(() => setNowMs(Date.now()), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [firstUpcoming, nowMs]);
  const assigned = useMemo(
    () => orders.filter((o) => o.assigned_driver_id),
    [orders],
  );
  const [linkedTicket, setLinkedTicket] = useState('');
  useEffect(() => {
    const readFragment = () => {
      const hash = window.location.hash;
      setLinkedTicket(/^#order-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(hash) ? hash.slice(1).toLowerCase() : '');
    };
    readFragment();
    window.addEventListener('hashchange', readFragment);
    return () => window.removeEventListener('hashchange', readFragment);
  }, []);
  const linkedQueue = assigned.some(order => 'order-' + order.id === linkedTicket) ? 'assigned'
    : needsDispatch.some(order => 'order-' + order.id === linkedTicket) ? 'unassigned'
    : upcoming.some(({ order }) => 'order-' + order.id === linkedTicket) ? 'scheduled' : null;
  const lastFocusedTicket = useRef('');
  useEffect(() => {
    if (!linkedQueue) {
      lastFocusedTicket.current = '';
      return;
    }
    // A new offer moves the ticket to another queue and removes its old DOM
    // node. Restore focus there if it was lost, respecting a user's new focus.
    if (lastFocusedTicket.current !== linkedTicket || document.activeElement === document.body) {
      document.getElementById(linkedTicket)?.focus();
    }
    lastFocusedTicket.current = linkedTicket;
  }, [linkedTicket, linkedQueue]);

  // "Online" here means REACHABLE, not merely flagged online — same rule
  // nearest_drivers applies since migration 201. A driver whose app stopped
  // reporting is not someone this count should promise ops they have.
  // nowMs comes from the shared 60s clock, so staleness re-evaluates on its own.
  const onlineDrivers = useMemo(
    () => drivers.filter((d) => isDispatchable(d, nowMs, maxPingAgeSeconds)),
    [drivers, nowMs, maxPingAgeSeconds],
  );

  async function cancelOrder(order: OpsOrder, reason: CancelReason) {
    if (cancelInFlight.current) return;
    cancelInFlight.current = true;
    setCancelBusy(true);
    try {
      const status = await cancelDispatchOrder(supabase, order, reason);
      if (!['delivered', 'rejected', 'cancelled'].includes(status)) {
        setCancelling({ ...order, status });
        toast(label('The order moved to a new stage. Review it before confirming.',
          'تغيّرت مرحلة الطلب. راجع الحالة الجديدة قبل التأكيد.'), 'info');
        return;
      }
      setCancelling(null);
      setSelectedOrder(selected => selected === order.id ? null : selected);
      setOrders(rows => rows.filter(row => row.id !== order.id));
      if (status === 'cancelled') {
        toast(label('Order cancelled', 'تم إلغاء الطلب'), 'success');
      } else {
        toast(label(`Current order status: ${readable(status)}.`, `حالة الطلب الحالية: ${readable(status, true)}.`), 'info');
      }
    } catch (error) {
      toast(safeDisplayError(error, { fallback: label(
        'Could not confirm cancellation. Check your connection. The next attempt will verify the order first.',
        'تعذّر تأكيد الإلغاء. تحقّق من الاتصال. ستُراجع حالة الطلب أولاً في المحاولة التالية.',
      ) }), 'error');
    } finally {
      cancelInFlight.current = false;
      setCancelBusy(false);
      setRealtimeRetryKey(key => key + 1);
    }
  }

  const driverName = (id: string | null) => drivers.find((d) => d.id === id)?.name ?? '—';

  const selected = orders.find((order) => order.id === selectedOrder && !offers.pending[order.id] && (dispatchOfferAt(order) ?? 0) <= nowMs &&
    (previousOffer ? order.assigned_driver_id !== null && !order.rider : !order.assigned_driver_id) &&
    (order.payment_method === 'cash_on_delivery' || order.payment_status === 'paid') &&
    ['placed','accepted','preparing','ready'].includes(order.status));
  const roster = [...drivers].sort((a, b) =>
    Number(isDispatchable(b, nowMs, maxPingAgeSeconds)) - Number(isDispatchable(a, nowMs, maxPingAgeSeconds))
    || a.status.localeCompare(b.status) || a.name.localeCompare(b.name)
  );
  const scheduleTime = useMemo(() => new Intl.DateTimeFormat(arabic ? 'ar-EG' : 'en-GB', {
    timeZone: 'Africa/Cairo', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }), [arabic]);
  const date = new Intl.DateTimeFormat(arabic ? 'ar-EG' : 'en-GB', {
    timeZone: 'Africa/Cairo', weekday: 'short', day: 'numeric', month: 'short',
  }).format(nowMs);

  function chooseOrder(orderId: string, expected: string|null = null) {
    if (offers.pending[orderId]) return;
    setPreviousOffer(expected);
    if (selected?.id === orderId) {
      setSelectedOrder(null);
      return;
    }
    setSelectedOrder(orderId);
    rosterHeading.current?.focus();
  }

  const pendingOffers = Object.values(offers.pending);

  return (
    <div className="dispatch-board" dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'}>
      <header className="dispatch-head">
        <div className="dispatch-head-copy">
          <div className="dispatch-location"><Icon name="location" size={14} />{label('Sharm el-Sheikh','شرم الشيخ')}</div>
          <h1>{label('Dispatch board','لوحة التوزيع')}</h1>
          <div className="dispatch-session">
          <button type="button" className="underline" lang={arabic ? 'en' : 'ar'} onClick={() => {
            const next = !arabic; setArabic(next); localStorage.setItem('dispatch-language', next ? 'ar' : 'en');
          }}>{arabic ? 'English' : 'العربية'}</button>
          <span>{date}</span>
          {realtimeState === 'connected' && <span className="live-label"><i aria-hidden />{label('Live updates','تحديث مباشر')}</span>}
        </div>
        </div>
        <div className="dispatch-head-photo" aria-hidden="true" />
      </header>

      {realtimeState !== 'connected' && (
        <div role="status" className={`dispatch-notice ${realtimeState === 'error' ? 'is-error' : ''}`}>
          <Icon name="signal" size={17} />
          <span>{realtimeState === 'error'
            ? label('Could not refresh orders and drivers.', 'تعذّر تحديث الطلبات والسائقين.')
            : realtimeState === 'offline' ? label('Offline. Showing the last orders and drivers received.', 'أنت غير متصل. تظهر آخر بيانات الطلبات والسائقين المستلمة.')
            : realtimeState === 'polling' ? label('Live connection unavailable. Checking every 15 seconds.','الاتصال المباشر غير متاح. تُحدّث البيانات كل ١٥ ثانية.')
            : realtimeState === 'connecting' ? label('Connecting to live dispatch…','جارٍ الاتصال بالتوزيع المباشر…') : label('Reconnecting live dispatch updates…','جارٍ استعادة الاتصال…')}</span>
          {(realtimeState === 'error' || realtimeState === 'polling') && (
            <button type="button" onClick={() => setRealtimeRetryKey((key) => key + 1)}>{label('Retry','إعادة المحاولة')}</button>
          )}
        </div>
      )}

      {linkedTicket && !linkedQueue && (realtimeState === 'polling' || realtimeState === 'connected') && (
        <p role="status" className="mb-3 rounded-lg border border-line p-3">
          {label('This order is no longer on the dispatch board.', 'هذا الطلب لم يعد موجودًا في لوحة التوزيع.')}
        </p>
      )}
      {pendingOffers.length > 0 && <section className="board-panel mb-4" aria-label={label('Driver offer checks', 'التحقق من عروض السائقين')}>
        {pendingOffers.map(({ attempt, state }) => {
          const waiting = state === 'checking' || state === 'sending';
          const rider = drivers.find(driver => driver.id === attempt.driverId)?.name;
          return <article key={attempt.orderId} className="order-ticket" data-testid={`offer-recovery-${attempt.orderId}`}>
            <div className="ticket-top"><strong className="ticket-code">{attempt.shortCode}</strong>{rider && <span dir="auto">{rider}</span>}</div>
            <p role="status">{state === 'sending' ? label('Sending the offer…', 'جارٍ إرسال العرض…') :
              state === 'checking' ? label('Checking the original offer…', 'جارٍ التحقق من العرض الأصلي…') :
              state === 'missing' ? label('No receipt yet. You can retry this same offer.', 'لا يوجد تأكيد حتى الآن. يمكنك إعادة محاولة إرسال نفس العرض.') :
              label('Waiting for confirmation. We’ll check again when connected.', 'في انتظار التأكيد. سنعاود التحقق عند الاتصال.')}</p>
            <div className="ticket-actions">
              <button type="button" className="cancel-link" disabled={waiting} onClick={() => void offers.check(attempt)}>{label('Check offer', 'تحقّق من العرض')}</button>
              {state === 'missing' && <button type="button" className="assign-button" onClick={() => void offers.retry(attempt)}>{label('Retry original offer', 'أعد محاولة العرض الأصلي')}</button>}
            </div>
          </article>;
        })}
      </section>}

      <dl aria-label={label('Dispatch totals','إجمالي التوزيع')} className="dispatch-totals">
        <Stat label={label('Needs dispatch','بانتظار التوزيع')} value={needsDispatch.length} icon="clock" emphasis={needsDispatch.length > 0} />
        <Stat label={label('Assigned / en route','عرض مرسل أو قيد التوصيل')} value={assigned.length} icon="scooter" />
        <Stat label={label('Drivers online','السائقون المتاحون')} value={onlineDrivers.length} icon="users" />
        <Stat label={label('Active orders','الطلبات النشطة')} value={orders.length} icon="layers" />
      </dl>

      <div className="dispatch-columns">
        <div className="dispatch-orders">
          <DispatchExceptions pendingOffers={offers.pending} orders={orders} driverName={driverName} select={chooseOrder} arabic={arabic} refreshKey={realtimeRetryKey} />
          <section className="board-panel">
            <div className="panel-heading">
              <h2>{label('Needs a driver','تحتاج إلى سائق')}</h2><span className="section-count">{needsDispatch.length}</span>
            </div>
            {needsDispatch.length === 0 ? (
              <EmptyHint icon="check">{label('No orders waiting for a driver.','لا توجد طلبات بانتظار سائق.')}</EmptyHint>
            ) : needsDispatch.map((order) => (
              <article id={`order-${order.id}`} tabIndex={-1} key={order.id} className={`order-ticket ${selected?.id === order.id ? 'is-selected' : ''}`}>
                <div className="ticket-top">
                  <span className="ticket-code">{order.short_code}</span>
                  <div className="ticket-state"><ElapsedChip arabic={arabic} placedAt={new Date(Math.max(Date.parse(order.placed_at), dispatchOfferAt(order) ?? 0)).toJSON() ?? order.placed_at} nowMs={nowMs} /><span className="stage-tag">{readable(order.status, arabic)}</span></div>
                </div>
                <h3 dir="auto">{order.restaurant_name}</h3>
                <div className="ticket-meta">
                  {order.zone && <span><Icon name="location" size={14} />{readable(order.zone, arabic)}</span>}
                  <span>{order.payment_method === 'cash_on_delivery' ? label('Cash on delivery','الدفع عند الاستلام') : label('Card','بطاقة')}</span>
                  <strong>{order.total_egp} {label('EGP','ج.م.')}</strong>
                </div>
                <div className="ticket-actions">
                  <button type="button" className="assign-button" onClick={() => chooseOrder(order.id)}
                    disabled={!!offers.pending[order.id] || (order.payment_method === 'card' && order.payment_status !== 'paid')} aria-pressed={selected?.id === order.id} aria-controls="driver-roster">
                    {order.payment_method === 'card' && order.payment_status !== 'paid' ? label('Awaiting payment','بانتظار الدفع') : selected?.id === order.id ? label('Choose a driver','اختر سائقًا') : label('Offer to driver','أرسل عرضًا لسائق')} <Icon name="chevronRight" size={15} />
                  </button>
                  <button className="cancel-link" onClick={() => setCancelling(order)} aria-label={label(`Cancel order ${order.short_code}`,`إلغاء الطلب ${order.short_code}`)}>{label('Cancel','إلغاء')}</button>
                </div>
              </article>
            ))}
          </section>

          {assigned.length > 0 && (
            <section className="board-panel">
              <div className="panel-heading"><h2>{label('In progress','جارٍ التنفيذ')}</h2><span className="section-count">{assigned.length}</span></div>
              {assigned.map((order) => (
                <article id={`order-${order.id}`} tabIndex={-1} className="assigned-ticket" key={order.id}>
                  <div className="assigned-main"><span className="ticket-code">{order.short_code}</span><h3 dir="auto">{order.restaurant_name}</h3></div>
                  <div className="assigned-progress"><span className="stage-tag">{readable(order.status, arabic)}</span>
                    <span className="assigned-rider"><Icon name="scooter" size={15} />{order.rider ? label('Accepted','قَبِل السائق') : label('Awaiting driver','بانتظار قبول السائق')} · {driverName(order.assigned_driver_id)}</span></div>
                  <button className="cancel-link" onClick={() => setCancelling(order)} aria-label={label(`Cancel order ${order.short_code}`,`إلغاء الطلب ${order.short_code}`)}>{label('Cancel','إلغاء')}</button>
                </article>
              ))}
            </section>
          )}
          {upcoming.length > 0 && <section className="board-panel" data-testid="scheduled-dispatch">
            <div className="panel-heading"><h2>{label('Scheduled orders', 'طلبات مجدولة')}</h2><span className="section-count">{upcoming.length}</span></div>
            {upcoming.map(({ order, opensAt }) => <article id={`order-${order.id}`} tabIndex={-1} className="assigned-ticket" key={order.id}>
              <div className="assigned-main"><span className="ticket-code">{order.short_code}</span><h3 dir="auto">{order.restaurant_name}</h3></div>
              <div className="assigned-progress">
                {Number.isFinite(opensAt) && order.scheduled_for ? <>
                  <span>{label('Scheduled for', 'موعد الطلب')} · <time dateTime={order.scheduled_for}>{scheduleTime.format(new Date(order.scheduled_for))}</time></span>
                  <span>{label('Driver offers from', 'تبدأ عروض التوصيل')} · <time dateTime={new Date(opensAt).toISOString()}>{scheduleTime.format(opensAt)}</time></span>
                  <span>{label('Cairo time', 'بتوقيت القاهرة')}</span>
                </> : <span>{label('Schedule unavailable', 'موعد الطلب غير متاح')}</span>}
              </div>
              <button className="cancel-link" onClick={() => setCancelling(order)} aria-label={label(`Cancel order ${order.short_code}`,`إلغاء الطلب ${order.short_code}`)}>{label('Cancel','إلغاء')}</button>
            </article>)}
          </section>}
        </div>

        <section className="board-panel roster" id="driver-roster">
          <div className="panel-heading"><h2 ref={rosterHeading} tabIndex={-1}>{label('Driver roster','قائمة السائقين')}</h2><span className="section-count">{roster.length}</span></div>
          {selected && <p role="status" className="roster-prompt">{label('Choose an available driver for','اختر سائقًا متاحًا للطلب')} <strong>{selected.short_code}</strong>.</p>}
          {!roster.length && <EmptyHint icon="users">{label('No active drivers on the roster.','لا يوجد سائقون نشطون في القائمة.')}</EmptyHint>}
          {roster.map((driver) => {
            const stale = driver.status === 'online' && isPingStale(driver.last_ping_at, nowMs, maxPingAgeSeconds);
            const assignable = Boolean(selected) && selected?.assigned_driver_id !== driver.id && isDispatchable(driver, nowMs, maxPingAgeSeconds);
            return (
              <button type="button" key={driver.id} disabled={!assignable}
                onClick={() => { if (selected) { offers.offer(selected.id, selected.short_code, driver.id, previousOffer); setSelectedOrder(null); } }}
                title={stale ? label('Last seen','آخر اتصال') + ' ' + lastSeenLabel(driver.last_ping_at, nowMs, arabic) : undefined}
                className={`driver-row ${assignable ? 'is-available' : ''}`}>
                <span className="driver-avatar" aria-hidden>{driver.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('')}</span>
                <span className="driver-content">
                  <strong dir="auto">{driver.name}</strong>
                  <span className="driver-details">{readable(driver.vehicle, arabic)}{driver.home_zone && ' · ' + readable(driver.home_zone, arabic)}</span>
                  <span className="driver-rating"><Icon name="star" size={12} /> {driver.rating}</span>
                </span>
                <span className={`driver-state ${stale ? 'stale' : driver.status}`}>
                  <i aria-hidden />{stale ? label('No signal','لا توجد إشارة') : readable(driver.status, arabic)}
                  {stale && <small>{lastSeenLabel(driver.last_ping_at, nowMs, arabic)}</small>}
                </span>
              </button>
            );
          })}
        </section>
      </div>

      {cancelling && (
        <CancelDialog
          arabic={arabic}
          order={cancelling}
          busy={cancelBusy}
          onConfirm={(reason) => cancelOrder(cancelling, reason)}
          onClose={() => {
            if (!cancelBusy) setCancelling(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * Confirm dialog for cancelling an order. Requires a fixed reason to be picked
 * before the action is enabled. Replaces the old founder-in-the-SQL-editor path.
 */
function CancelDialog({
  arabic,
  order,
  busy,
  onConfirm,
  onClose,
}: {
  arabic: boolean;
  order: OpsOrder;
  busy: boolean;
  onConfirm: (reason: CancelReason) => void;
  onClose: () => void;
}) {
  const label = (en: string, ar: string) => arabic ? ar : en;
  const [reason, setReason] = useState<CancelReason | ''>('');

  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="cancel-order-title"
      className="cancel-dialog w-full max-w-sm rounded-2xl border border-line bg-white p-5 shadow-lg"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (busy || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      }}
    >
      <h3 id="cancel-order-title" className="text-base font-bold text-ink">
        {label(`Cancel ${order.short_code}?`,`هل تريد إلغاء الطلب ${order.short_code}؟`)}
      </h3>
      <p className="mt-1 text-sm text-ink2">
        {order.restaurant_name} · {readable(order.status, arabic)} · {order.total_egp} {label('EGP. This cannot be undone.', 'ج.م. لا يمكن التراجع عن الإلغاء.')}
        {order.assigned_driver_id && label(' Any assigned driver is freed automatically.', ' سيصبح السائق المعيّن متاحًا تلقائيًا.')}
      </p>

      <label className="mt-4 block">
        <span className="mb-1 block text-sm font-semibold text-ink2">{label('Reason','سبب الإلغاء')}</span>
        <select
          value={reason}
          onChange={(e) => setReason(e.target.value as CancelReason)}
          disabled={busy}
          className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm outline-none focus:border-accent"
        >
          <option value="" disabled>
            {label('Select a reason…','اختر سببًا…')}
          </option>
          {CANCEL_REASONS.map((r) => (
            <option key={r} value={r}>
              {readable(r,arabic)}
            </option>
          ))}
        </select>
      </label>

      <div className="mt-5 flex gap-2">
        <button
          onClick={onClose}
          disabled={busy}
          className="flex-1 rounded-xl border border-line py-2 text-sm font-semibold text-ink2 hover:bg-sand disabled:opacity-50"
        >
          {label('Keep order','الاحتفاظ بالطلب')}
        </button>
        <button
          onClick={() => reason && onConfirm(reason)}
          disabled={!reason || busy}
          className="flex-1 rounded-xl bg-red py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? label('Cancelling…','جارٍ الإلغاء…') : label('Cancel order','إلغاء الطلب')}
        </button>
      </div>
    </dialog>
  );
}

/**
 * Minutes since the order was placed, color-stepped so a stale unassigned
 * order screams: neutral under 5m, amber 5-10m, red past 10m.
 */
function ElapsedChip({ placedAt, nowMs, arabic }: { placedAt: string; nowMs: number; arabic: boolean }) {
  const mins = Math.max(0, Math.floor((nowMs - new Date(placedAt).getTime()) / 60_000));
  const style =
    mins > 10 ? 'bg-redsoft text-red' : mins >= 5 ? 'bg-amber/10 text-amber' : 'bg-sand text-ink2';
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${style}`}>{new Intl.NumberFormat(arabic ? 'ar-EG' : 'en-GB').format(mins)}{arabic ? ' د' : 'm'}</span>;
}

const arabicLabels: Record<string,string> = {
  placed:'طلب جديد', accepted:'مقبول', preparing:'قيد التجهيز', ready:'جاهز', picked_up:'تم الاستلام',
  delivered:'تم التسليم', rejected:'مرفوض', cancelled:'ملغي', out_for_delivery:'في الطريق', online:'متاح', offline:'غير متصل', on_job:'في توصيل', car:'سيارة', bicycle:'دراجة',
  scooter:'سكوتر', motorbike:'دراجة نارية', naama:'خليج نعمة', hadaba:'الهضبة', nabq:'نبق', old_market:'السوق القديم',
  soho:'سوهو', sharks_bay:'خليج القرش', el_salam:'السلام', mubarak_7:'مبارك ٧', el_rowaisat:'الرويسات',
  hay_el_nour:'حي النور', el_hadaba_residential:'هضبة أم السيد',
  'Restaurant closed':'المطعم مغلق', 'Out of stock':'نفد المخزون', 'Customer request':'طلب العميل',
  'No driver available':'لا يوجد سائق متاح', 'Duplicate order':'طلب مكرر', Other:'سبب آخر',
};
function readable(value: string, arabic = false) {
  if (arabic && arabicLabels[value]) return arabicLabels[value];
  const words = value.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Stat({ label, value, icon, emphasis }: { label: string; value: number; icon: IconName; emphasis?: boolean }) {
  return (
    <div className={emphasis ? 'needs-attention' : undefined}>
      <dt><Icon name={icon} size={16} />{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function EmptyHint({ children, icon }: { children: React.ReactNode; icon: IconName }) {
  return <div className="board-empty"><span><Icon name={icon} size={23} /></span><p>{children}</p></div>;
}
