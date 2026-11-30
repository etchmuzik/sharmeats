'use client';

import { useEffect, useState } from 'react';
import { useMerchantLanguage } from './MerchantLanguage';
import { MerchantShell } from './MerchantShell';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { MerchantContext, MerchantOrder } from '@/lib/types';
import { MERCHANT_QUEUE_FILTER } from '@/lib/merchantQueue';
import { BusyPrep } from './BusyPrep';
import { ManualIntake } from './ManualIntake';
import { ServiceHours } from './ServiceHours';
import { OrderQueue } from './OrderQueue';
import { SignOutButton } from './SignOutButton';
import { OrderQueueSkeleton } from './Skeleton';
import { TierStatusCard } from './TierStatusCard';
import { StatementsCard } from './StatementsCard';
import { TodayStrip } from './TodayStrip';
import { LegalLinks } from './LegalLinks';
import { Wizard } from './onboarding/Wizard';
import { ApplicationStatus } from './onboarding/ApplicationStatus';
import { resolveOnboardingPhase, type StaffOnboardingRow } from '@/lib/onboarding';
import {
  canToggleOpen,
  staffRoleLabel,
} from '@/lib/capabilities';
import { ScorecardCard } from './ScorecardCard';
import { resolveMerchantOrders } from '@/lib/webState';

type Phase =
  | { state: 'loading' }
  | { state: 'apply' } // no merchant_staff link yet → onboarding wizard
  | { state: 'pending'; staff: StaffOnboardingRow; sub: 'submitted' | 'rejected' }
  | { state: 'error' } // [H-BIZ1] transient fetch failure — retry, not "no restaurant"
  | { state: 'ready'; ctx: MerchantContext; initialOrders: MerchantOrder[] };

/**
 * Merchant dashboard root — pure client-side (static export, no server).
 *
 * Auth is enforced in the browser: no session → redirect to /login. We then
 * resolve the staffer's merchant (RLS-scoped) and load the initial active
 * queue; OrderQueue keeps it live via Realtime. (Previously this was an SSR
 * server component reading the session from cookies + a middleware guard.)
 */
export default function DashboardPage() {
  const { text, direction, language } = useMerchantLanguage();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  // The manual intake flag is seeded by the merchant lookup and refreshed after each change.
  const [isOpen, setIsOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0); // [H-BIZ1] bump to retry the load

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;

    (async () => {
      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();
      if (cancelled) return;
      if (sessionError) {
        setPhase({ state: 'error' });
        return;
      }
      if (!session) {
        router.replace('/login');
        return;
      }

      // Resolve which merchant this staffer belongs to (RLS-scoped).
      // Ordered so a multi-brand account (cloud kitchen) resolves the SAME
      // brand on every load — bare .limit(1) with no order returned an
      // arbitrary row that could change between reloads. The kitchen's
      // combined order queue lives in apps/restaurant; this dashboard
      // deterministically manages the first brand alphabetically.
      const { data: staffRows, error: staffErr } = await supabase
        .from('merchant_staff')
        .select(
          'restaurant_id, staff_role, restaurants(name, is_open, onboarding_status, onboarding_rejection_reason)',
        )
        .order('restaurant_id', { ascending: true })
        .limit(1);

      if (cancelled) return;
      // [H-BIZ1] A query failure is NOT the same as "no restaurant linked".
      // Previously the error was discarded and staffRows was undefined → the
      // owner saw "not linked" mid-shift on any network blip. Show a retry.
      if (staffErr) {
        setPhase({ state: 'error' });
        return;
      }

      // Supabase types a to-one embed as an array; at runtime it's a single
      // object for merchant_staff→restaurants. Cast via unknown (pre-existing;
      // tsc flagged the direct cast — routed through unknown to satisfy it).
      const staff = staffRows?.[0] as unknown as
        | {
            restaurant_id: string;
            staff_role: string;
            restaurants: {
              name: string;
              is_open: boolean;
              onboarding_status: string;
              onboarding_rejection_reason: string | null;
            };
          }
        | undefined;

      if (!staff) {
        setPhase({ state: 'apply' });
        return;
      }

      const onboarding = resolveOnboardingPhase(staff as unknown as StaffOnboardingRow);
      if (onboarding === 'submitted' || onboarding === 'rejected') {
        setPhase({ state: 'pending', staff: staff as unknown as StaffOnboardingRow, sub: onboarding });
        return;
      }

      const ctx: MerchantContext = {
        restaurantId: staff.restaurant_id,
        restaurantName: staff.restaurants?.name ?? 'Your restaurant',
        isOpen: staff.restaurants?.is_open ?? false,
        staffRole: staff.staff_role,
      };

      // Initial active queue (card orders show once paid; COD shows immediately).
      const { data: orders, error: ordersError } = await supabase
        .from('orders')
        .select('*')
        .eq('restaurant_id', ctx.restaurantId)
        .or(MERCHANT_QUEUE_FILTER)
        .order('placed_at', { ascending: true });

      if (cancelled) return;
      const orderState = resolveMerchantOrders<MerchantOrder>({
        data: orders as MerchantOrder[] | null,
        error: ordersError,
      });
      if (orderState.state === 'error') {
        setPhase({ state: 'error' });
        return;
      }
      setIsOpen(ctx.isOpen);
      setPhase({ state: 'ready', ctx, initialOrders: orderState.orders });
    })().catch(() => {
      if (!cancelled) setPhase({ state: 'error' });
    });

    return () => {
      cancelled = true;
    };
  }, [router, reloadKey]);

  useEffect(() => {
    if (phase.state !== 'error') return;
    const retry = () => {
      setPhase({ state: 'loading' });
      setReloadKey(key => key + 1);
    };
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [phase.state]);

  if (phase.state === 'loading') return <OrderQueueSkeleton />;

  if (phase.state === 'error') {
    return (
      <main dir={direction} lang={language} className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">{text('Could not load the order board', 'تعذّر تحميل لوحة الطلبات')}</h1>
          <p className="mt-2 text-ink2">{text('Check your connection and try again.', 'تحقق من اتصالك وحاول مجددًا.')}</p>
          <div className="mt-6 flex flex-col items-center gap-3">
            <button
              onClick={() => {
                setPhase({ state: 'loading' });
                setReloadKey((k) => k + 1);
              }}
              className="rounded-lg bg-accent px-6 py-2 font-semibold text-white"
            >
              {text('Retry', 'إعادة المحاولة')}
            </button>
            <SignOutButton />
          </div>
        </div>
      </main>
    );
  }

  if (phase.state === 'apply') {
    return <Wizard onSubmitted={() => setReloadKey((k) => k + 1)} />;
  }

  if (phase.state === 'pending') {
    return <ApplicationStatus staff={phase.staff} phase={phase.sub} />;
  }

  const { ctx, initialOrders } = phase;

  const mayToggleOpen = canToggleOpen(ctx.staffRole);

  return (
    <MerchantShell
      name={ctx.restaurantName}
      role={staffRoleLabel(ctx.staffRole)}
      page="orders"
      action={<ManualIntake key={ctx.restaurantId} restaurantId={ctx.restaurantId} editable={mayToggleOpen} open={isOpen} onConfirmed={setIsOpen} />}
    >
      <div dir={direction} className="merchant-title-row">
        {/* The high-frequency order workflow follows the operator’s language. */}
        <h1 lang={language}>{text('Order board', 'لوحة الطلبات')}</h1>
        <TodayStrip restaurantId={ctx.restaurantId} />
      </div>
      <BusyPrep key={ctx.restaurantId} restaurantId={ctx.restaurantId} editable={mayToggleOpen} />
      <ServiceHours key={'hours-' + ctx.restaurantId} restaurantId={ctx.restaurantId} manualOpen={isOpen} editable={mayToggleOpen} />
      <OrderQueue context={ctx} initialOrders={initialOrders} />

      <div className="merchant-reports" aria-label="Restaurant reports">
        <ScorecardCard restaurantId={ctx.restaurantId} />
        <TierStatusCard />
        <StatementsCard />
      </div>

      <footer className="merchant-footer">
        <LegalLinks />
      </footer>
    </MerchantShell>
  );
}
