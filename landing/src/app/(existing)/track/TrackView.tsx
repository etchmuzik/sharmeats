'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getSupabase } from '@/lib/supabase';
import DocumentHeader from '../DocumentHeader';

/**
 * The shape mig 195's get_shared_order returns. Deliberately small: no address,
 * no items, no prices, no phone, no customer name, no ids.
 */
interface SharedOrder {
  short_code: string;
  status: string;
  eta_at: string | null;
  restaurant_name: string | null;
  restaurant_lat: number | null;
  restaurant_lng: number | null;
  driver_name: string | null;
  driver_vehicle: string | null;
  driver_rating: number | null;
  driver_lat: number | null;
  driver_lng: number | null;
  driver_pinged_at: string | null;
}

const STEPS = ['accepted', 'preparing', 'ready', 'picked_up', 'out_for_delivery'] as const;

const STATUS_COPY: Record<string, string> = {
  placed: 'Order placed',
  accepted: 'Accepted by the restaurant',
  preparing: 'Being prepared',
  ready: 'Ready for pickup',
  picked_up: 'Picked up',
  out_for_delivery: 'On the way',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  rejected: 'Cancelled',
};

/** Poll interval. The driver ping is throttled server-side, so faster buys nothing. */
const POLL_MS = 15_000;

/**
 * A position is stale if the driver has not pinged recently — mirrors the
 * customer app's own "reconnecting" treatment rather than showing a dot that is
 * quietly minutes old.
 */
const STALE_AFTER_MS = 90_000;

function minutesUntil(iso: string | null, nowMs: number): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - nowMs;
  if (!Number.isFinite(ms)) return null;
  return Math.round(ms / 60_000);
}

export default function TrackView() {
  const [order, setOrder] = useState<SharedOrder | null>(null);
  const [state, setState] = useState<'loading' | 'ok' | 'gone' | 'error'>('loading');
  const [now, setNow] = useState(() => Date.now());

  // Query param rather than a path segment: this site is a static export, so a
  // dynamic [token] route would need generateStaticParams for tokens that do not
  // exist at build time.
  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get('t');
    if (!token) {
      setState('gone');
      return;
    }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let request: AbortController;

    // One request at a time. A slow response must never restore the map after
    // a newer lookup has already reported that sharing has stopped.
    async function load() {
      request = new AbortController();
      const timeout = setTimeout(() => request.abort(), POLL_MS);
      try {
        const { data, error } = await getSupabase()
          .rpc('get_shared_order', { p_token: token })
          .abortSignal(request.signal);
        if (disposed) return;
        if (error || !Array.isArray(data)) throw new Error('Tracking unavailable');
        const row = data[0] as SharedOrder | undefined;
        setOrder(row ?? null);
        if (!row) {
          // Revoked, expired and unknown links have the same final state.
          setState('gone');
          return;
        }
        setNow(Date.now());
        setState('ok');
      } catch {
        if (disposed) return;
        setOrder(null);
        setState('error');
      } finally {
        clearTimeout(timeout);
      }
      timer = setTimeout(load, POLL_MS);
    }

    void load();
    return () => {
      disposed = true;
      clearTimeout(timer);
      request.abort();
    };
  }, []);

  if (state === 'loading') {
    return <Shell heading={<h1>Loading…</h1>} />;
  }

  if (state === 'error') {
    return (
      <Shell heading={<h1>Tracking is temporarily unavailable</h1>}>
        <p>We’ll try again automatically in 15 seconds.</p>
      </Shell>
    );
  }

  if (state === 'gone' || !order) {
    return (
      <Shell heading={<h1>This link isn&apos;t active</h1>}>
        <p>
          Check the link with the person who sent it. They may have stopped sharing,
          or the link may have expired.
        </p>
        <StoreLinks />
      </Shell>
    );
  }

  const terminal = ['delivered', 'cancelled', 'rejected'].includes(order.status);
  const stepIndex = STEPS.indexOf(order.status as (typeof STEPS)[number]);
  const etaMin = minutesUntil(order.eta_at, now);
  const pingAge = order.driver_pinged_at ? now - new Date(order.driver_pinged_at).getTime() : null;
  const positionStale = pingAge === null || !Number.isFinite(pingAge) || pingAge > STALE_AFTER_MS;
  const hasDot = (order.status === 'picked_up' || order.status === 'out_for_delivery')
    && Number.isFinite(order.driver_lat) && Number.isFinite(order.driver_lng);

  return (
    <Shell heading={
      <>
        <p>Order {order.short_code}</p>
        <h1>{STATUS_COPY[order.status] ?? order.status}</h1>
      </>
    }>

      {!terminal && etaMin !== null && (
        <p className="delivery-eta">
          {etaMin > 0 ? `Arriving in about ${etaMin} min` : 'Arriving any moment'}
        </p>
      )}
      {order.restaurant_name && (
        <p>From {order.restaurant_name}</p>
      )}

      {/* Progress. Deliberately coarse — five states, no timestamps. */}
      {!terminal && (
        <ol className="delivery-progress" aria-label="Delivery progress">
          {STEPS.map((s, i) => (
            <li
              key={s}
              className={i <= stepIndex ? 'reached' : undefined}
            />
          ))}
        </ol>
      )}

      {order.driver_name && !terminal && (
        <div className="delivery-courier">
          <div className="delivery-initial">
            {order.driver_name.charAt(0)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-bold">{order.driver_name}</p>
            <p className="delivery-vehicle">
              {order.driver_vehicle}
              {order.driver_rating ? ` · ★ ${order.driver_rating}` : ''}
            </p>
          </div>
          {hasDot && (
            <span
              className={positionStale ? 'delivery-signal stale' : 'delivery-signal'}
            >
              {positionStale ? 'Reconnecting' : 'Live'}
            </span>
          )}
        </div>
      )}

      {hasDot && (
        <div className="delivery-map">
          <iframe
            title="Driver location"
            className="h-64 w-full border-0"
            loading="lazy"
            /*
             * no-referrer, NOT the browser default. This page's URL carries the
             * share token in `?t=`, and a Referer header would hand that token
             * to openstreetmap.org on every map load — putting a live,
             * unguessable capability into a third party's access logs. The
             * embed does not need a referrer to render.
             */
            referrerPolicy="no-referrer"
            src={osmEmbedUrl(order.driver_lat as number, order.driver_lng as number)}
          />
        </div>
      )}

      {/* Said plainly, because the recipient did not consent to anything and
          should know what they are and are not being shown. */}
      <p className="delivery-notice">
        This page shows the courier&apos;s position while the order is moving. It never shows
        the delivery address, the order contents, or anyone&apos;s contact details.
        The link expires two hours after delivery or when sharing is turned off.
      </p>

      <StoreLinks />
    </Shell>
  );
}

/**
 * OpenStreetMap embed rather than a Google Maps key: this page is served from a
 * static export with no server to proxy a key through, and shipping a billable
 * key in public HTML for an unauthenticated page invites abuse.
 */
function osmEmbedUrl(lat: number, lng: number): string {
  const d = 0.006; // ~600 m box; enough context without pinpointing a building
  const bbox = [lng - d, lat - d / 2, lng + d, lat + d / 2].join('%2C');
  return `https://www.openstreetmap.org/export/embed.html?bbox=${bbox}&layer=mapnik&marker=${lat}%2C${lng}`;
}

function Shell({ heading, children }: { heading: React.ReactNode; children?: React.ReactNode }) {
  return (
    <main className="public-document delivery-tracker">
      <DocumentHeader tracking>{heading}</DocumentHeader>
      <div className="document-copy">{children}</div>
    </main>
  );
}

function StoreLinks() {
  return (
    <p className="delivery-app">
      Ordering in Sharm el-Sheikh?{' '}
      <Link href="/order/">
        Get the app
      </Link>
      .
    </p>
  );
}
