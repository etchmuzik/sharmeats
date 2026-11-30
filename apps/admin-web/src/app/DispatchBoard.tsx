'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import type { OpsDriver, OpsOrder } from '@/lib/types';
import {
  DEFAULT_MAX_PING_AGE_SECONDS,
  isDispatchable,
  isPingStale,
  lastSeenLabel,
} from '@/lib/dispatch';
import { Icon, type IconName } from './Icon';
import { useToast } from './Toast';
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
  initialOrders,
  initialDrivers,
  maxPingAgeSeconds = DEFAULT_MAX_PING_AGE_SECONDS,
}: {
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
    'connecting' | 'connected' | 'reconnecting' | 'error'
  >('connecting');
  const [realtimeRetryKey, setRealtimeRetryKey] = useState(0);
  const [selectedOrder, setSelectedOrder] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Order pending cancellation confirmation (id), and whether the RPC is in flight.
  const [cancelling, setCancelling] = useState<OpsOrder | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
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
    setRealtimeState('connecting');
    const channelName = uniqueRealtimeChannelName('ops:board');
    const ch = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, (p) => {
        if (!active) return;
        const row = p.new as OpsOrder;
        if (!row?.id) return;
        const terminal = ['delivered', 'cancelled', 'rejected'].includes(row.status);
        setOrders((prev) => {
          const rest = prev.filter((o) => o.id !== row.id);
          return terminal ? rest : [...rest, row].sort((a, b) => a.placed_at.localeCompare(b.placed_at));
        });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers' }, (p) => {
        if (!active) return;
        const row = p.new as OpsDriver;
        if (!row?.id) return;
        setDrivers((prev) => {
          const rest = prev.filter((d) => d.id !== row.id);
          return row.is_active ? [...rest, row] : rest;
        });
      })
      .subscribe((status) => {
        if (!active) return;
        const action = realtimeStatusAction(status);
        if (action === 'reconnecting') {
          setRealtimeState('reconnecting');
          return;
        }
        // Terminal: supabase-js will not rejoin a closed channel. Surface the
        // error state so the Retry control (which builds a fresh channel) is
        // reachable, instead of a "Reconnecting…" banner that never resolves.
        if (action === 'closed') {
          setRealtimeState('error');
          return;
        }
        // [202 F-16] On (re)connect, refetch the board. supabase-js rejoins the
        // channel after a network drop but never replays events emitted during
        // the outage — every other realtime consumer in the repo carries this
        // fix ([H-CUST2]); the dispatch board, the one surface where a missed
        // event means an order sits undispatched, was the only one without it.
        // Also closes the join-window gap after the initial SSR load.
        //
        // Both selects mirror the server-rendered queries in page.tsx exactly;
        // a narrower projection here would blank fields the cards render.
        if (action !== 'resync') return;

        void Promise.all([
          supabase
            .from('orders')
            .select(
              'id, short_code, restaurant_id, restaurant_name, status, payment_method, payment_status, fulfillment_type, total_egp, delivery_fee_egp, assigned_driver_id, zone, address_snapshot, placed_at, eta_at',
            )
            .not('status', 'in', '(delivered,cancelled,rejected)')
            .order('placed_at', { ascending: true }),
          supabase
            .from('drivers')
            .select(
              'id, name, phone, vehicle, status, is_verified, is_active, rating, home_zone, last_ping_at',
            )
            .eq('is_active', true)
            .order('status', { ascending: true }),
        ]).then(([ordersResult, driversResult]) => {
          if (!active) return;
          if (ordersResult.error || driversResult.error) {
            setRealtimeState('error');
            return;
          }
          setOrders((ordersResult.data as OpsOrder[] | null) ?? []);
          setDrivers((driversResult.data as OpsDriver[] | null) ?? []);
          setRealtimeState('connected');
        });
      });
    return () => {
      active = false;
      void supabase.removeChannel(ch);
    };
  }, [supabase, realtimeRetryKey]);

  const needsDispatch = useMemo(
    () =>
      orders.filter(
        (o) =>
          o.fulfillment_type === 'platform' &&
          !o.assigned_driver_id &&
          // 'placed' included (2026-07-27): a pre-accept order was invisible on
          // every ops screen — the one state where a stuck order could neither
          // be seen nor cancelled. Auto-accept normally clears it in ~3 min, so
          // a placed order lingering here means that flag is off or broken;
          // the ElapsedChip ages it and the existing cancel action applies
          // (advance_order_status allows admin cancel of any non-terminal).
          ['placed', 'accepted', 'preparing', 'ready'].includes(o.status),
      ),
    [orders],
  );
  const assigned = useMemo(
    () => orders.filter((o) => o.assigned_driver_id),
    [orders],
  );
  // "Online" here means REACHABLE, not merely flagged online — same rule
  // nearest_drivers applies since migration 201. A driver whose app stopped
  // reporting is not someone this count should promise ops they have.
  // nowMs comes from the shared 60s clock, so staleness re-evaluates on its own.
  const onlineDrivers = useMemo(
    () => drivers.filter((d) => isDispatchable(d, nowMs, maxPingAgeSeconds)),
    [drivers, nowMs, maxPingAgeSeconds],
  );

  const assign = useCallback(
    async (orderId: string, driverId: string) => {
      setBusy(true);
      const { error } = await supabase.rpc('assign_driver', {
        p_order_id: orderId,
        p_driver_id: driverId,
      });
      setBusy(false);
      if (error) {
        toast(safeDisplayError(error, { fallback: 'Could not assign this driver. Please try again.' }), 'error');
        return;
      }
      toast('Driver assigned', 'success');
      setSelectedOrder(null);
      // Optimistic — Realtime will reconcile.
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? { ...o, assigned_driver_id: driverId } : o)),
      );
    },
    [supabase, toast],
  );

  const cancelOrder = useCallback(
    async (orderId: string, reason: CancelReason) => {
      setCancelBusy(true);
      // advance_order_status: admin/dispatcher may move any non-terminal order
      // to 'cancelled' (mig 054 matrix). The reason is stored in cancel_reason,
      // and the terminal-status trigger frees any assigned driver server-side.
      const { error } = await supabase.rpc('advance_order_status', {
        p_order_id: orderId,
        p_new_status: 'cancelled',
        p_note: reason,
      });
      setCancelBusy(false);
      if (error) {
        toast(safeDisplayError(error, { fallback: 'Could not cancel this order. Please try again.' }), 'error');
        return;
      }
      toast('Order cancelled', 'success');
      setCancelling(null);
      if (selectedOrder === orderId) setSelectedOrder(null);
      // Optimistic — Realtime will reconcile (terminal orders drop off the board).
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
    },
    [supabase, toast, selectedOrder],
  );

  const driverName = (id: string | null) => drivers.find((d) => d.id === id)?.name ?? '—';

  const selected = needsDispatch.find((order) => order.id === selectedOrder);
  const roster = [...drivers].sort((a, b) =>
    Number(isDispatchable(b, nowMs, maxPingAgeSeconds)) - Number(isDispatchable(a, nowMs, maxPingAgeSeconds))
    || a.status.localeCompare(b.status) || a.name.localeCompare(b.name)
  );
  const date = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', weekday: 'short', day: 'numeric', month: 'short',
  }).format(nowMs);

  function chooseOrder(orderId: string) {
    if (selected?.id === orderId) {
      setSelectedOrder(null);
      return;
    }
    setSelectedOrder(orderId);
    rosterHeading.current?.focus();
  }

  return (
    <div className="dispatch-board">
      <header className="dispatch-head">
        <div className="dispatch-head-copy">
          <div className="dispatch-location"><Icon name="location" size={14} />Sharm el-Sheikh</div>
          <h1>Dispatch board</h1>
          <div className="dispatch-session">
            <span>{date}</span>
            {realtimeState === 'connected' && <span className="live-label"><i aria-hidden />Live updates</span>}
          </div>
        </div>
        <div className="dispatch-head-photo" aria-hidden="true" />
      </header>

      {realtimeState !== 'connected' && (
        <div role="status" className={`dispatch-notice ${realtimeState === 'error' ? 'is-error' : ''}`}>
          <Icon name="signal" size={17} />
          <span>{realtimeState === 'error'
            ? 'Dispatch could not resync. Existing rows remain visible, but current orders and drivers are not verified.'
            : realtimeState === 'connecting' ? 'Connecting to live dispatch…' : 'Reconnecting live dispatch updates…'}</span>
          {realtimeState === 'error' && (
            <button type="button" onClick={() => setRealtimeRetryKey((key) => key + 1)}>Retry</button>
          )}
        </div>
      )}

      <dl aria-label="Dispatch totals" className="dispatch-totals">
        <Stat label="Needs dispatch" value={needsDispatch.length} icon="clock" emphasis={needsDispatch.length > 0} />
        <Stat label="Assigned / en route" value={assigned.length} icon="scooter" />
        <Stat label="Drivers online" value={onlineDrivers.length} icon="users" />
        <Stat label="Active orders" value={orders.length} icon="layers" />
      </dl>

      <div className="dispatch-columns">
        <div className="dispatch-orders">
          <section className="board-panel">
            <div className="panel-heading">
              <h2>Needs a driver</h2><span className="section-count">{needsDispatch.length}</span>
            </div>
            {needsDispatch.length === 0 ? (
              <EmptyHint icon="check">No orders waiting for a driver.</EmptyHint>
            ) : needsDispatch.map((order) => (
              <article key={order.id} className={`order-ticket ${selected?.id === order.id ? 'is-selected' : ''}`}>
                <div className="ticket-top">
                  <span className="ticket-code">{order.short_code}</span>
                  <div className="ticket-state"><ElapsedChip placedAt={order.placed_at} nowMs={nowMs} /><span className="stage-tag">{readable(order.status)}</span></div>
                </div>
                <h3 dir="auto">{order.restaurant_name}</h3>
                <div className="ticket-meta">
                  {order.zone && <span><Icon name="location" size={14} />{readable(order.zone)}</span>}
                  <span>{order.payment_method === 'cash_on_delivery' ? 'Cash on delivery' : 'Card'}</span>
                  <strong>{order.total_egp} EGP</strong>
                </div>
                <div className="ticket-actions">
                  <button type="button" className="assign-button" onClick={() => chooseOrder(order.id)}
                    aria-pressed={selected?.id === order.id} aria-controls="driver-roster">
                    {selected?.id === order.id ? 'Choose a driver' : 'Assign driver'} <Icon name="chevronRight" size={15} />
                  </button>
                  <button className="cancel-link" onClick={() => setCancelling(order)} aria-label={`Cancel order ${order.short_code}`}>Cancel</button>
                </div>
              </article>
            ))}
          </section>

          {assigned.length > 0 && (
            <section className="board-panel">
              <div className="panel-heading"><h2>In progress</h2><span className="section-count">{assigned.length}</span></div>
              {assigned.map((order) => (
                <article className="assigned-ticket" key={order.id}>
                  <div className="assigned-main"><span className="ticket-code">{order.short_code}</span><h3 dir="auto">{order.restaurant_name}</h3></div>
                  <div className="assigned-progress"><span className="stage-tag">{readable(order.status)}</span>
                    <span className="assigned-rider"><Icon name="scooter" size={15} />{driverName(order.assigned_driver_id)}</span></div>
                  <button className="cancel-link" onClick={() => setCancelling(order)} aria-label={`Cancel order ${order.short_code}`}>Cancel</button>
                </article>
              ))}
            </section>
          )}
        </div>

        <section className="board-panel roster" id="driver-roster">
          <div className="panel-heading"><h2 ref={rosterHeading} tabIndex={-1}>Driver roster</h2><span className="section-count">{roster.length}</span></div>
          {selected && <p role="status" className="roster-prompt">Choose an available driver for <strong>{selected.short_code}</strong>.</p>}
          {!roster.length && <EmptyHint icon="users">No active drivers on the roster.</EmptyHint>}
          {roster.map((driver) => {
            const stale = driver.status === 'online' && isPingStale(driver.last_ping_at, nowMs, maxPingAgeSeconds);
            const assignable = Boolean(selected) && isDispatchable(driver, nowMs, maxPingAgeSeconds);
            return (
              <button type="button" key={driver.id} disabled={!assignable || busy}
                onClick={() => selected && assign(selected.id, driver.id)}
                title={stale ? `Last seen ${lastSeenLabel(driver.last_ping_at, nowMs)}` : undefined}
                className={`driver-row ${assignable ? 'is-available' : ''}`}>
                <span className="driver-avatar" aria-hidden>{driver.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('')}</span>
                <span className="driver-content">
                  <strong dir="auto">{driver.name}</strong>
                  <span className="driver-details">{readable(driver.vehicle)}{driver.home_zone && ' · ' + readable(driver.home_zone)}</span>
                  <span className="driver-rating"><Icon name="star" size={12} /> {driver.rating}</span>
                </span>
                <span className={`driver-state ${stale ? 'stale' : driver.status}`}>
                  <i aria-hidden />{stale ? 'No signal' : driver.status === 'on_job' ? 'On job' : readable(driver.status)}
                  {stale && <small>{lastSeenLabel(driver.last_ping_at, nowMs)}</small>}
                </span>
              </button>
            );
          })}
        </section>
      </div>

      {cancelling && (
        <CancelDialog
          order={cancelling}
          busy={cancelBusy}
          onConfirm={(reason) => cancelOrder(cancelling.id, reason)}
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
  order,
  busy,
  onConfirm,
  onClose,
}: {
  order: OpsOrder;
  busy: boolean;
  onConfirm: (reason: CancelReason) => void;
  onClose: () => void;
}) {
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
        Cancel {order.short_code}?
      </h3>
      <p className="mt-1 text-sm text-ink2">
        {order.restaurant_name} · {order.total_egp} EGP. This cannot be undone.
        {order.assigned_driver_id && ' Any assigned driver is freed automatically.'}
      </p>

      <label className="mt-4 block">
        <span className="mb-1 block text-sm font-semibold text-ink2">Reason</span>
        <select
          value={reason}
          onChange={(e) => setReason(e.target.value as CancelReason)}
          disabled={busy}
          className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm outline-none focus:border-accent"
        >
          <option value="" disabled>
            Select a reason…
          </option>
          {CANCEL_REASONS.map((r) => (
            <option key={r} value={r}>
              {r}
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
          Keep order
        </button>
        <button
          onClick={() => reason && onConfirm(reason)}
          disabled={!reason || busy}
          className="flex-1 rounded-xl bg-red py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {busy ? 'Cancelling…' : 'Cancel order'}
        </button>
      </div>
    </dialog>
  );
}

/**
 * Minutes since the order was placed, color-stepped so a stale unassigned
 * order screams: neutral under 5m, amber 5-10m, red past 10m.
 */
function ElapsedChip({ placedAt, nowMs }: { placedAt: string; nowMs: number }) {
  const mins = Math.max(0, Math.floor((nowMs - new Date(placedAt).getTime()) / 60_000));
  const style =
    mins > 10 ? 'bg-redsoft text-red' : mins >= 5 ? 'bg-amber/10 text-amber' : 'bg-sand text-ink2';
  return <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${style}`}>{mins}m</span>;
}

function readable(value: string) {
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
