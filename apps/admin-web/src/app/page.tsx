'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { reviewFragment } from '@/lib/dispatchReview';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { OpsDriver, OpsOrder } from '@/lib/types';
import { DispatchBoard } from './DispatchBoard';
import { SignOutButton } from './SignOutButton';
import { DispatchBoardSkeleton } from './Skeleton';
import { LegalLinks } from './LegalLinks';
import { resolveOpsAccess, resolveOpsDashboardData } from '@/lib/webState';
import { readLimit, retryDelay } from '../../../../packages/dashboard-reads';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'error' }
  | {
      state: 'ready';
      operatorId: string;
      orders: OpsOrder[];
      drivers: OpsDriver[];
      maxPingAgeSeconds: number;
    };

/**
 * Ops dispatch dashboard root — pure client-side (static export, no server).
 *
 * Auth + role gate run in the browser: no session → /login; non-admin/dispatcher
 * → unauthorized. Then loads the active orders + drivers; DispatchBoard keeps
 * them live via Realtime. (Was an SSR server component + middleware guard.)
 */
export default function OpsPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const failures = useRef(0);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    const fail = () => {
      if (cancelled) return;
      // A late answer must not replace the newer attempt that follows.
      cancelled = true;
      failures.current++;
      setPhase({ state: 'error' });
    };
    const limit = setTimeout(fail, readLimit(failures.current));

    (async () => {
      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();
      if (cancelled) return;
      if (sessionError) {
        fail();
        return;
      }
      if (!session) {
        router.replace('/login' + reviewFragment(window.location.hash));
        return;
      }

      // Gate: only admin / dispatcher.
      const { data: me, error: meError } = await supabase
        .from('users')
        .select('role, display_name')
        .eq('id', session.user.id)
        .single();
      if (cancelled) return;
      const access = resolveOpsAccess({
        data: me as { role: string | null; display_name: string | null } | null,
        error: meError,
      });
      if (access.state === 'error') {
        fail();
        return;
      }
      if (access.state !== 'allowed') {
        setPhase({ state: access.state });
        return;
      }

      // Active orders + drivers (admin RLS = broad read), plus the dispatch
      // freshness window so this board applies the SAME rule nearest_drivers
      // does (migration 201) instead of a second hardcoded copy that can drift.
      const [ordersResult, driversResult, pingSettingResult] = await Promise.all([
        supabase
          .from('orders')
          .select(
            'id, short_code, restaurant_id, restaurant_name, status, payment_method, payment_status, fulfillment_type, total_egp, delivery_fee_egp, assigned_driver_id, rider, zone, address_snapshot, placed_at, eta_at, scheduled_for, sla_minutes',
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
        // maybeSingle, not single: a missing row or a missing grant must degrade
        // to the documented default, never blank the whole dashboard.
        supabase
          .from('platform_settings')
          .select('value')
          .eq('key', 'dispatch_max_ping_age_seconds')
          .maybeSingle(),
      ]);

      if (cancelled) return;
      const dashboard = resolveOpsDashboardData<OpsOrder, OpsDriver>({
        orders: {
          data: ordersResult.data as OpsOrder[] | null,
          error: ordersResult.error,
        },
        drivers: {
          data: driversResult.data as OpsDriver[] | null,
          error: driversResult.error,
        },
        pingSetting: {
          data: pingSettingResult.data as { value: unknown } | null,
          error: pingSettingResult.error,
        },
      });
      if (dashboard.state === 'error') {
        fail();
        return;
      }
      failures.current = 0;
      setPhase({
        state: 'ready',
        operatorId: session.user.id,
        orders: dashboard.orders,
        drivers: dashboard.drivers,
        maxPingAgeSeconds: dashboard.maxPingAgeSeconds,
      });
    })().catch(fail).finally(() => clearTimeout(limit));

    return () => {
      cancelled = true;
      clearTimeout(limit);
    };
  }, [router, reloadKey]);

  useEffect(() => {
    if (phase.state !== 'error') return;
    // Each failure sets a new phase, so this waits again and tries until the board opens.
    const retry = () => setReloadKey((key) => key + 1);
    const timer = setTimeout(retry, retryDelay(failures.current));
    window.addEventListener('online', retry);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [phase]);

  if (phase.state === 'loading') {
    return (
      <main className="min-h-screen bg-bg">
        <DispatchBoardSkeleton />
      </main>
    );
  }

  if (phase.state === 'unauthorized') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">Not authorized</h1>
          <p className="mt-2 text-ink2">This dashboard is for Sharm Eats operations staff only.</p>
          <div className="mt-6">
            <SignOutButton />
          </div>
        </div>
      </main>
    );
  }

  if (phase.state === 'error') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">Couldn&apos;t load dispatch</h1>
          <p className="mt-2 text-ink2">
            The live orders and driver list could not be verified. Check the connection. We are trying again automatically.
          </p>
          <div className="mt-6 flex flex-col items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setPhase({ state: 'loading' });
                setReloadKey((key) => key + 1);
              }}
              className="rounded-lg bg-accent px-6 py-2 font-semibold text-white"
            >
              Retry
            </button>
            <SignOutButton />
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-bg">
      <DispatchBoard
        key={phase.operatorId}
        operatorId={phase.operatorId}
        initialOrders={phase.orders}
        initialDrivers={phase.drivers}
        maxPingAgeSeconds={phase.maxPingAgeSeconds}
      />

      <footer className="border-t border-line px-6 py-6">
        <LegalLinks />
      </footer>
    </main>
  );
}
