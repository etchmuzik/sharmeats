'use client';

import { kitchenStartAt, kitchenWorklist } from '@sharmeats/kitchen-queue';
import { safeDisplayError } from '@/lib/displayError';
import { recordQueueSnapshot } from '@/lib/sentry';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { MerchantContext, MerchantOrder, OrderStatus } from '@/lib/types';
import { useMerchantLanguage } from './MerchantLanguage';
import { reconcileTickets, needsCashConfirmation, MERCHANT_QUEUE_FILTER } from '@/lib/merchantQueue';
import { OrderCard } from './OrderCard';
import { Icon } from './Icon';
import { useToast } from './Toast';
import { OrderChat } from './OrderChat';
import { useOrderChats } from './useOrderChats';
import {
  registerNotificationWorker,
  requestNotificationPermission,
  notificationPermission,
  notifyNewMessage,
  notifyNewOrder,
} from './notify';
import { realtimeStatusAction, uniqueRealtimeChannelName } from '@/lib/webState';
import { readLimit, readWithin } from '../../../../packages/dashboard-reads';
import { requestScreenWakeLock, shouldRepeatRing, type ScreenWakeLock } from '@/lib/kitchenBell';

/**
 * Live order queue. Server-rendered initial orders are hydrated here, then a
 * Realtime postgres_changes subscription keeps the list current. New incoming
 * orders trigger a sound + visual pulse so a busy kitchen never misses one.
 *
 * All status changes go through the advance_order_status RPC (server-enforced
 * state machine); this component never writes orders.status directly.
 */
export function OrderQueue({
  context,
  brands,
  initialOrders,
}: {
  context: MerchantContext;
  brands?: MerchantContext[];
  initialOrders: MerchantOrder[];
}) {
  const supabase = createSupabaseBrowserClient();
  const { toast } = useToast();
  const { text, language, direction } = useMerchantLanguage();
  const latestLanguage = useRef(language);
  latestLanguage.current = language;
  const [orders, setOrders] = useState<MerchantOrder[]>(initialOrders);
  // Changing intake or the management selector must not tear down live order subscriptions.
  const scope = brands?.map(brand => brand.restaurantId).join(',') || context.restaurantId;
  const restaurantIds = useMemo(() => scope.split(','), [scope]);
  const [brandFilter, setBrandFilter] = useState('');
  const latest = useRef(initialOrders);
  const refreshQueue = useRef<() => Promise<void>>(async () => {});
  const needsReadback = useRef(new Set<string>());
  const [unverified, setUnverified] = useState(new Set<string>());
  const [newIds, setNewIds] = useState<Set<string>>(new Set());
  const [realtimeState, setRealtimeState] = useState<
    'connecting' | 'connected' | 'reconnecting' | 'polling' | 'offline' | 'error'
  >('connecting');
  const [realtimeRetryKey, setRealtimeRetryKey] = useState(0);
  // Notification permission state, so the header can show an "Enable alerts"
  // button until the operator grants OS-level new-order notifications.
  const [notifyPerm, setNotifyPerm] = useState<NotificationPermission | 'unsupported'>('default');
  // Web Audio context for the new-order chime. Created lazily on first use (and
  // only in the browser) because AudioContext can't be constructed during SSR
  // and browsers block audio until a user gesture. Reused across chimes.
  const audioCtxRef = useRef<AudioContext | null>(null);
  // When the bell last rang, so it can repeat while an order still waits.
  const lastRingRef = useRef<number | null>(null);
  // Browsers block sound until the page is clicked once. Until then a banner
  // asks for that click, so the first order of the shift is not silent.
  const [soundArmed, setSoundArmed] = useState(false);
  // Shared clock for the elapsed-since-placed chips on NEW orders — one 60s
  // interval for the whole list, not one per card.
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    let subscribed = false;
    let channelClosed = false;
    let inFlight: Promise<void> | undefined;
    let queued: Promise<void> | undefined;
    let failures = 0;
    const changes = new Map<string, MerchantOrder>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    setRealtimeState(navigator.onLine ? 'connecting' : 'offline');

    function publish(rows: MerchantOrder[]) {
      const previousIds = new Set(latest.current.map(row => row.id));
      latest.current = rows;
      setOrders(rows);
      for (const row of rows) {
        if (row.status !== 'placed' || previousIds.has(row.id)) continue;
        setBrandFilter(current => current === row.restaurant_id ? current : '');
        playChime();
        void notifyNewOrder(row.id, row.short_code, latestLanguage.current);
        setNewIds(prev => new Set(prev).add(row.id));
        const timer = setTimeout(() => {
          timers.delete(timer);
          setNewIds(prev => {
            const copy = new Set(prev);
            copy.delete(row.id);
            return copy;
          });
        }, 8_000);
        timers.add(timer);
      }
    }

    function refresh(): Promise<void> {
      if (!active || !navigator.onLine) return Promise.resolve();
      if (inFlight) {
        queued ??= inFlight.then(() => {
          queued = undefined;
          if (active) return refresh();
        });
        return queued;
      }
      inFlight = fetchSnapshot().finally(() => { inFlight = undefined; });
      return inFlight;
    }

    async function fetchSnapshot() {
      const startedAt = document.visibilityState === 'visible' ? performance.now() : null;
      changes.clear();
      // An older in-flight read cannot confirm an action that finished after it started.
      const checking = [...needsReadback.current];
      try {
        const query = supabase.from('orders').select('*');
        // Every later check waits for this read, so it must end even when no answer comes.
        const { data, error } = await readWithin(readLimit(failures), signal => (restaurantIds.length === 1
          ? query.eq('restaurant_id', restaurantIds[0]) : query.in('restaurant_id', restaurantIds))
          .or(MERCHANT_QUEUE_FILTER)
          .abortSignal(signal)
          .order('placed_at', { ascending: true }));
        if (error || !Array.isArray(data)) throw error ?? new Error('Queue snapshot unavailable');
        if (!active) return;
        failures = 0;
        publish(reconcileTickets(data as MerchantOrder[], changes.values()));
        if (checking.length) {
          for (const orderId of checking) needsReadback.current.delete(orderId);
          setUnverified(new Set(needsReadback.current));
        }
        setRealtimeState(navigator.onLine ? (subscribed ? 'connected' : 'polling') : 'offline');
        recordQueueSnapshot(startedAt, 'success');
      } catch {
        if (!active) return;
        failures++;
        setRealtimeState(navigator.onLine ? 'error' : 'offline');
        recordQueueSnapshot(startedAt, 'failure');
      }
    }

    refreshQueue.current = refresh;
    const name = uniqueRealtimeChannelName(`merchant:${context.restaurantId}:orders`);
    const channel = supabase.channel(name).on('postgres_changes', {
      event: '*', schema: 'public', table: 'orders', filter: restaurantIds.length === 1
        ? `restaurant_id=eq.${restaurantIds[0]}` : `restaurant_id=in.(${restaurantIds.join(',')})`,
    }, payload => {
      const row = payload.new as MerchantOrder;
      if (!active || !row?.id || !restaurantIds.includes(row.restaurant_id)) return;
      if (inFlight) changes.set(row.id, row);
      publish(reconcileTickets(latest.current, [row]));
    }).subscribe(status => {
      if (!active) return;
      const action = realtimeStatusAction(status);
      if (action === 'resync') { subscribed = true; channelClosed = false; void refresh(); }
      if (action === 'reconnecting' || action === 'closed') {
        subscribed = false;
        if (action === 'closed') channelClosed = true;
        setRealtimeState(navigator.onLine ? 'reconnecting' : 'offline');
        void refresh();
      }
    });
    // Supabase rejoins interrupted channels itself. A CLOSED channel requires a new subscription.
    function recover() {
      if (!active || !navigator.onLine) return;
      if (channelClosed) {
        channelClosed = false;
        setRealtimeRetryKey(key => key + 1);
      } else {
        void refresh();
      }
    }
    function onOffline() {
      subscribed = false;
      channelClosed = true;
      setRealtimeState('offline');
    }
    if (realtimeRetryKey > 0) void refresh();
    const poll = setInterval(recover, 30_000);
    const onFocus = () => { if (document.visibilityState === 'visible') recover(); };
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('online', recover);
    window.addEventListener('offline', onOffline);
    return () => {
      active = false;
      refreshQueue.current = async () => {};
      clearInterval(poll);
      timers.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('online', recover);
      window.removeEventListener('offline', onOffline);
      void supabase.removeChannel(channel);
    };
  }, [context.restaurantId, restaurantIds, supabase, realtimeRetryKey]);

  useEffect(() => {
    void registerNotificationWorker();
    setNotifyPerm(notificationPermission());
  }, []);

  // Ask for notification permission (must be from a click). Wired to the header
  // "Enable alerts" button.
  const enableAlerts = useCallback(async () => {
    const result = await requestNotificationPermission();
    setNotifyPerm(result);
    if (result === 'granted') {
      toast(text('Order alerts enabled', 'تم تفعيل تنبيهات الطلبات'), 'success');
    } else if (result === 'denied') {
      toast(text('Alerts blocked — enable notifications for this site in your browser', 'التنبيهات محظورة. فعّل إشعارات الموقع في المتصفح.'), 'error');
    }
  }, [toast, text]);

  // Audible new-order chime via the Web Audio API — a real two-note beep, not the
  // old silent 44-byte WAV (which had no sample data, so it was inaudible). A
  // busy kitchen needs to HEAR an order land. Browsers gate audio until the first
  // user gesture, so the first order after a fresh page load may be silent until
  // the operator clicks once; every order after that chimes. Best-effort — never
  // throws into the Realtime handler.
  function playChime() {
    try {
      if (typeof window === 'undefined') return;
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = audioCtxRef.current ?? (audioCtxRef.current = new Ctor());
      if (ctx.state === 'suspended') void ctx.resume();
      lastRingRef.current = Date.now();

      // Two short descending notes (880Hz → 660Hz) — a recognizable "ding-dong".
      const now = ctx.currentTime;
      [
        { freq: 880, start: 0, dur: 0.18 },
        { freq: 660, start: 0.2, dur: 0.28 },
      ].forEach(({ freq, start, dur }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        // Quick attack, smooth decay so it's a pleasant chime, not a click.
        gain.gain.setValueAtTime(0.0001, now + start);
        gain.gain.exponentialRampToValueAtTime(0.6, now + start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur);
      });
    } catch {
      /* audio unavailable / blocked until first interaction — best-effort only */
    }
  }

  // Arm the bell on the first click or key press anywhere on the page. The
  // banner is removed only after that click has finished: removing it on
  // pointerdown shifts the queue up mid-click, so the button under the pointer
  // (often Accept) would never receive the click.
  useEffect(() => {
    if (soundArmed) return;
    const arm = () => {
      try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctor) {
          const ctx = audioCtxRef.current ?? (audioCtxRef.current = new Ctor());
          if (ctx.state === 'suspended') void ctx.resume();
        }
      } catch {
        /* best-effort */
      }
      window.setTimeout(() => setSoundArmed(true), 0);
    };
    window.addEventListener('click', arm, { once: true });
    window.addEventListener('keydown', arm, { once: true });
    return () => {
      window.removeEventListener('click', arm);
      window.removeEventListener('keydown', arm);
    };
  }, [soundArmed]);

  // Repeat the bell while any order still waits for the kitchen to accept it.
  const waitingCount = orders.filter(row => row.status === 'placed').length;
  const waitingRef = useRef(waitingCount);
  waitingRef.current = waitingCount;
  const playChimeRef = useRef(playChime);
  playChimeRef.current = playChime;
  const hasWaiting = waitingCount > 0;
  useEffect(() => {
    if (!hasWaiting) return;
    const timer = setInterval(() => {
      if (shouldRepeatRing(waitingRef.current, Date.now(), lastRingRef.current)) playChimeRef.current();
    }, 5_000);
    return () => clearInterval(timer);
  }, [hasWaiting]);

  // Keep the screen awake while the queue is open, so a sleeping display does
  // not pause the page. Browsers drop the lock when the tab is hidden, so it is
  // asked for again each time the page comes back into view.
  useEffect(() => {
    let lock: ScreenWakeLock | null = null;
    let active = true;
    const acquire = async () => {
      if (document.visibilityState !== 'visible') return;
      const next = await requestScreenWakeLock();
      if (!active) { void next?.release().catch(() => {}); return; }
      lock = next;
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void acquire(); };
    void acquire();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release().catch(() => {});
    };
  }, []);

  // Chats: the bell rings once for each arrival, and never shows what was written.
  const { threads, changed: chatChanged, refresh: refreshChats } = useOrderChats(supabase, thread => {
    if (!restaurantIds.includes(thread.restaurant_id)) return;
    playChime();
    void notifyNewMessage(thread.order_id, thread.short_code, latestLanguage.current);
  });
  const [openThread, setOpenThread] = useState('');
  const queued = new Set(orders.map(row => row.id));
  // Finished orders have left the board, so their unread chats are listed above it.
  const otherChats = threads.filter(row => restaurantIds.includes(row.restaurant_id) && !queued.has(row.order_id) &&
    (row.unread > 0 || row.order_id === openThread));

  const pending = useRef(new Set<string>());
  const [busyIds, setBusyIds] = useState(new Set<string>());
  async function runOrderAction(orderId: string, request: () => PromiseLike<{ error: unknown }>) {
    if (!navigator.onLine || pending.current.has(orderId) || needsReadback.current.has(orderId)) return;
    pending.current.add(orderId);
    setBusyIds(new Set(pending.current));
    try {
      const { error } = await request();
      if (error) throw error;
    } catch (error) {
      toast(safeDisplayError(error, { fallback: text('Could not confirm this change. Refreshing the ticket.', 'تعذّر تأكيد التغيير. جارٍ تحديث الطلب.') }), 'error');
    } finally {
      // Require a successful later snapshot even if the write response was lost.
      needsReadback.current.add(orderId);
      setUnverified(new Set(needsReadback.current));
      await refreshQueue.current();
      pending.current.delete(orderId);
      setBusyIds(new Set(pending.current));
    }
  }

  function controlsFor(order: MerchantOrder) {
    const orderId = order.id;
    return {
      brandName: brands && brands.length > 1 ? brands.find(brand => brand.restaurantId === order.restaurant_id)?.restaurantName : undefined,
      busy: busyIds.has(orderId) || realtimeState === 'offline',
      chat: { unread: threads.find(row => row.order_id === orderId)?.unread ?? 0, changed: chatChanged, onRead: () => { void refreshChats(); } },
      checkTicket: unverified.has(orderId) ? () => { void refreshQueue.current(); } : undefined,
    };
  }

  function advance(orderId: string, next: OrderStatus, note?: string) {
    return runOrderAction(orderId, () => supabase.rpc('advance_order_status', {
      p_order_id: orderId, p_new_status: next, p_note: note ?? null,
    }));
  }

  const [target, setTarget] = useState('');
  useEffect(() => {
    const followHash = () => {
      const orderHash = window.location.hash.startsWith('#order-') ? window.location.hash.slice(1) : '';
      if (orderHash) setBrandFilter('');
      setTarget(orderHash);
    };
    const fromWorker = (event: MessageEvent) => {
      if (event.data?.type !== 'open-order-ticket' || typeof event.data.hash !== 'string') return;
      window.location.hash = event.data.hash;
      followHash();
      document.getElementById(event.data.hash.slice(1))?.focus();
    };
    followHash();
    window.addEventListener('hashchange', followHash);
    navigator.serviceWorker?.addEventListener('message', fromWorker);
    return () => {
      window.removeEventListener('hashchange', followHash);
      navigator.serviceWorker?.removeEventListener('message', fromWorker);
    };
  }, []);
  const otherIncoming = brandFilter && orders.some(row => row.status === 'placed' && row.restaurant_id !== brandFilter);
  const visible = brandFilter ? orders.filter(order => order.restaurant_id === brandFilter) : orders;
  const { active: inKitchen, upcoming, held } = kitchenWorklist(visible, nowMs);
  const nextStart = upcoming.length ? kitchenStartAt(upcoming[0]) : null;
  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
    const timer = nextStart === null ? undefined : window.setTimeout(tick, Math.min(Math.max(0, nextStart - Date.now()), 2_147_483_647));
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', tick);
    };
  }, [nextStart]);

  const targetAvailable = orders.some(row => `order-${row.id}` === target);
  const targetLane = [inKitchen, upcoming, held].findIndex(lane => lane.some(row => `order-${row.id}` === target));
  const focusedTicket = useRef('');
  useEffect(() => {
    if (!targetAvailable) { focusedTicket.current = ''; return; }
    if (focusedTicket.current !== target || document.activeElement === document.body) {
      document.getElementById(target)?.focus();
    }
    focusedTicket.current = target;
  }, [target, targetAvailable, targetLane]);

  const outstandingCash = visible.filter(needsCashConfirmation);
  const incoming = visible.filter((o) => o.status === 'placed');
  const ready = visible.filter((o) => ['ready', 'picked_up', 'out_for_delivery'].includes(o.status));

  return (
    <section dir={direction} lang={language} aria-label={text('Active order queue', 'قائمة الطلبات الجارية')} className="merchant-queue">
      {brands && brands.length > 1 && <nav className="queue-brands" aria-label={text('Filter orders', 'تصفية الطلبات')}>
        <button aria-pressed={!brandFilter} onClick={() => setBrandFilter('')}>{text('All','الكل')} · {orders.length.toLocaleString(language)}</button>
        {brands.map(brand => <button key={brand.restaurantId} aria-pressed={brandFilter === brand.restaurantId}
          onClick={() => setBrandFilter(brand.restaurantId)}>
          <bdi>{brand.restaurantName}</bdi> · {orders.filter(row => row.restaurant_id === brand.restaurantId).length.toLocaleString(language)}
        </button>)}
      </nav>}
      {otherIncoming && <button type="button" className="mb-2 min-h-11 font-bold text-red underline"
        onClick={() => setBrandFilter('')}>{text('New orders at other restaurants · Show all','طلبات جديدة لمطاعم أخرى · عرض الكل')}</button>}
      {target && !targetAvailable && (realtimeState === 'connected' || realtimeState === 'polling') && (
        <p role="status" className="mb-3 rounded-lg border border-line p-3">
          {text('This ticket is no longer in the active queue.', 'لم يعد هذا الطلب في قائمة الطلبات الجارية.')}
        </p>
      )}
      {realtimeState !== 'connected' && (
        <div
          role="status"
          className={`mb-4 flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            realtimeState === 'error'
              ? 'border-red bg-redsoft text-red'
              : 'border-amber/40 bg-amber/10 text-ink2'
          }`}
        >
          <span>
            {realtimeState === 'error'
              ? text('The live queue could not refresh. Existing orders are still shown, but new changes are not verified.', 'تعذّر تحديث القائمة المباشرة. تظهر آخر طلبات معروفة. جارٍ إعادة المحاولة تلقائياً.')
              : realtimeState === 'offline'
                ? text('Offline. Showing the last orders received. Updates resume when you reconnect.', 'أنت غير متصل. تظهر آخر الطلبات المستلمة وسيُستأنف التحديث عند عودة الاتصال.')
                : realtimeState === 'polling'
                  ? text('Live updates are unavailable. Checking for orders every 30 seconds.', 'التحديث المباشر غير متاح. يتم التحقق من الطلبات كل ٣٠ ثانية.')
                  : realtimeState === 'connecting'
                    ? text('Connecting to live orders…', 'جارٍ الاتصال بالطلبات المباشرة…')
                    : text('Reconnecting live order updates…', 'جارٍ إعادة الاتصال بتحديثات الطلبات…')}
          </span>
          {realtimeState === 'error' && (
            <button
              type="button"
              onClick={() => setRealtimeRetryKey((key) => key + 1)}
              className="shrink-0 rounded-lg border border-red px-3 py-1.5 font-semibold"
            >
              {text('Retry', 'إعادة المحاولة')}
            </button>
          )}
        </div>
      )}
      {!soundArmed && (
        <div className="merchant-alerts">
          <Icon name="bell" size={19} />
          <span>{text(
            'Click anywhere once to turn on the order bell. Keep this page open: new orders ring only while it is open.',
            'اضغط في أي مكان مرة واحدة لتشغيل جرس الطلبات. أبقِ هذه الصفحة مفتوحة: الطلبات الجديدة ترنّ فقط أثناء فتحها.',
          )}</span>
        </div>
      )}
      {notifyPerm === 'default' && (
        <div className="merchant-alerts">
          <Icon name="bell" size={19} />
          <span>{text('Get notified when new orders arrive, even in another tab.', 'تلقَّ تنبيهاً بالطلبات الجديدة حتى أثناء عرض تبويب آخر.')}</span>
          <button type="button" onClick={enableAlerts}>{text('Enable alerts', 'تفعيل التنبيهات')}</button>
        </div>
      )}
      {notifyPerm === 'denied' && (
        <details className="blocked-alerts">
          <summary>{text('Order alerts are blocked. How to enable them', 'التنبيهات محظورة. طريقة التفعيل')}</summary>
          <p>{text('Allow notifications for this site in your browser settings.', 'اسمح بإشعارات هذا الموقع في إعدادات المتصفح.')}</p>
        </details>
      )}
      {otherChats.length > 0 && <section className="queue-chats" aria-label={text('Messages about finished orders', 'رسائل عن طلبات منتهية')}>
        <h2>{text('Messages about finished orders', 'رسائل عن طلبات منتهية')}</h2>
        {otherChats.map(row => openThread === row.order_id
          ? <OrderChat key={row.order_id} orderId={row.order_id} shortCode={row.short_code} changed={chatChanged}
              onRead={() => { void refreshChats(); }} onClose={() => setOpenThread('')} />
          : <button key={row.order_id} type="button" className="ticket-chat unread" onClick={() => setOpenThread(row.order_id)}>
              {row.short_code} <b>{text(`${row.unread} new`, `${row.unread.toLocaleString(language)} جديدة`)}</b>
            </button>)}
      </section>}
      <div className="queue-overview">
        <nav className="queue-jumps" aria-label={text('Jump to an order stage', 'انتقل إلى مرحلة الطلب')}>
          <a href="#queue-new">{text('New', 'جديدة')} <b>{incoming.length.toLocaleString(language)}</b></a>
          <a href="#queue-kitchen">{text('In kitchen', 'في المطبخ')} <b>{inKitchen.length.toLocaleString(language)}</b></a>
          {held.length > 0 && <a href="#queue-held">{text('On hold', 'معلّقة')} <b>{held.length.toLocaleString(language)}</b></a>}
          {upcoming.length > 0 && <a href="#queue-scheduled">{text('Scheduled', 'مجدولة')} <b>{upcoming.length.toLocaleString(language)}</b></a>}
          {outstandingCash.length > 0 && <a href="#queue-cash">{text('Cash','النقدية')} <b>{outstandingCash.length.toLocaleString(language)}</b></a>}
          <a href="#queue-ready">{text('Ready / out', 'جاهزة أو خرجت للتوصيل')} <b>{ready.length.toLocaleString(language)}</b></a>
        </nav>
        {realtimeState === 'connected' && <span className="queue-live"><i aria-hidden />{text('Live updates', 'تحديثات مباشرة')}</span>}
      </div>
      <div className="merchant-lanes">
        <Column title={text("New orders", "طلبات جديدة")} count={incoming.length} kind="new">
          {incoming.map((o) => (
            <OrderCard
              key={o.id}
              order={o}
              {...controlsFor(o)}
              isNew={newIds.has(o.id)}
              nowMs={nowMs}
              onAccept={() => advance(o.id, 'accepted')}
              onReject={(reason) => advance(o.id, 'rejected', reason)}
            />
          ))}
        </Column>

        <Column title={text("In kitchen", "في المطبخ")} count={inKitchen.length} kind="kitchen">
          {inKitchen.map((o) => (
            <OrderCard
              key={o.id}
              order={o}
              {...controlsFor(o)}
              nowMs={nowMs}
              onPrimary={
                o.status === 'accepted'
                  ? { label: text('Start preparing', 'بدء التحضير'), run: () => advance(o.id, 'preparing') }
                  : { label: text('Mark ready', 'الطلب جاهز'), run: () => advance(o.id, 'ready') }
              }
            />
          ))}
        </Column>

        <Column title={text("Ready / out", "جاهزة أو خرجت للتوصيل")} count={ready.length} kind="ready">
          {ready.map((o) => (
            <OrderCard
              key={o.id}
              order={o}
              {...controlsFor(o)}
              onPrimary={
                // Self-delivery follows the same state machine as driver dispatch:
                // ready -> picked_up -> out_for_delivery -> delivered. Skipping
                // straight to out_for_delivery is an ILLEGAL_TRANSITION in
                // advance_order_status, so the order would stall at 'ready' forever.
                o.fulfillment_type === 'self_delivery' && o.status === 'ready'
                  ? { label: text('Picked up', 'تم الاستلام'), run: () => advance(o.id, 'picked_up') }
                  : o.fulfillment_type === 'self_delivery' && o.status === 'picked_up'
                    ? { label: text('Out for delivery', 'خرج للتوصيل'), run: () => advance(o.id, 'out_for_delivery') }
                    : o.fulfillment_type === 'self_delivery' && o.status === 'out_for_delivery'
                      ? { label: text('Mark delivered', 'تأكيد التسليم'), run: () => advance(o.id, 'delivered') }
                      : undefined
              }
            />
          ))}
        </Column>
      </div>
      {held.length > 0 && <div className="mt-4">
        <Column title={text('On hold · review needed', 'طلبات معلّقة للمراجعة')} count={held.length} kind="held">
          {held.map(order => <OrderCard key={order.id} order={order} {...controlsFor(order)} />)}
        </Column>
      </div>}
      {upcoming.length > 0 && <div className="mt-4">
        <Column title={text('Scheduled preparation', 'مواعيد التحضير القادمة')} count={upcoming.length} kind="scheduled">
          {upcoming.map(order => <OrderCard key={order.id} order={order} {...controlsFor(order)} />)}
        </Column>
      </div>}
      {outstandingCash.length > 0 && <section id="queue-cash" tabIndex={-1} className="mt-4 space-y-2">
        <h2 className="font-bold">{text('Delivered · cash to confirm', 'تم التسليم · تحصيل بانتظار التأكيد')}</h2>
        {outstandingCash.map(order => <OrderCard key={order.id} order={order} {...controlsFor(order)}
          onCollect={() => runOrderAction(order.id, () => supabase.rpc('mark_cod_collected', { p_order_id: order.id, p_amount: order.total_egp }))} />)}
      </section>}
    </section>
  );
}

const laneDetails = {
  new: { icon: 'tray', empty: ['No new orders', 'لا توجد طلبات جديدة'] },
  kitchen: { icon: 'pot', empty: ['No orders in preparation', 'لا توجد طلبات قيد التحضير'] },
  held: { icon: 'bell', empty: ['No tickets on hold', 'لا توجد طلبات معلّقة'] },
  scheduled: { icon: 'clock', empty: ['No upcoming preparation', 'لا توجد مواعيد تحضير قادمة'] },
  ready: { icon: 'scooter', empty: ['No orders ready or out', 'لا توجد طلبات جاهزة أو خرجت للتوصيل'] },
} as const;

function Column({ title, count, kind, children }: {
  title: string;
  count: number;
  kind: keyof typeof laneDetails;
  children: React.ReactNode;
}) {
  const { text } = useMerchantLanguage();
  const { icon, empty } = laneDetails[kind];
  return (
    <section id={`queue-${kind}`} tabIndex={-1} className={`merchant-lane lane-${kind}`}>
      <div className="merchant-lane-head">
        <span className="lane-symbol"><Icon name={icon} size={19} /></span>
        <h2>{title}</h2>
        <span className="lane-count">{count}</span>
      </div>
      {count ? <div className="space-y-3">{children}</div> :
        <p className="lane-empty">{text(empty[0], empty[1])}</p>}
    </section>
  );
}
