'use client';

import { useEffect, useRef, useState } from 'react';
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
import { Join } from './onboarding/Join';
import { ApplicationStatus } from './onboarding/ApplicationStatus';
import { PapersCard } from './onboarding/BusinessPapers';
import { loadBrands } from '@/lib/brands';
import { resolveOnboardingPhase, type StaffOnboardingRow } from '@/lib/onboarding';
import {
  canToggleOpen,
  staffRoleLabel,
} from '@/lib/capabilities';
import { ScorecardCard } from './ScorecardCard';
import { resolveMerchantOrders } from '@/lib/webState';
import { readLimit, retryDelay } from '../../../../packages/dashboard-reads';

type Phase =
  | { state: 'loading' }
  | { state: 'apply' } // no merchant_staff link yet → onboarding wizard
  | { state: 'pending'; staff: StaffOnboardingRow; sub: 'submitted' | 'rejected' }
  | { state: 'error' } // [H-BIZ1] transient fetch failure — retry, not "no restaurant"
  | { state: 'ready'; brands: MerchantContext[]; initialOrders: MerchantOrder[] };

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
  const [selected, setSelected] = useState('');
  const [reloadKey, setReloadKey] = useState(0); // [H-BIZ1] bump to retry the load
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
        router.replace('/login');
        return;
      }

      const { brands, first } = await loadBrands(supabase, session.user.id);
      if (cancelled) return;
      if (!first) { setPhase({ state: 'apply' }); return; }
      if (!brands.length) {
        const sub = resolveOnboardingPhase(first);
        if (sub === 'submitted' || sub === 'rejected') setPhase({ state: 'pending', staff: first, sub });
        else fail();
        return;
      }

      // Initial active queue (card orders show once paid; COD shows immediately).
      const { data: orders, error: ordersError } = await supabase
        .from('orders')
        .select('*')
        .in('restaurant_id', brands.map(brand => brand.restaurantId))
        .or(MERCHANT_QUEUE_FILTER)
        .order('placed_at', { ascending: true });

      if (cancelled) return;
      const orderState = resolveMerchantOrders<MerchantOrder>({
        data: orders as MerchantOrder[] | null,
        error: ordersError,
      });
      if (orderState.state === 'error') {
        fail();
        return;
      }
      failures.current = 0;
      setSelected(new URLSearchParams(window.location.search).get('brand') ?? '');
      setPhase({ state: 'ready', brands, initialOrders: orderState.orders });
    })().catch(fail).finally(() => clearTimeout(limit));

    return () => {
      cancelled = true;
      clearTimeout(limit);
    };
  }, [router, reloadKey]);

  useEffect(() => {
    if (phase.state !== 'error') return;
    // Each failure sets a new phase, so this waits again and tries until the board opens.
    const retry = () => setReloadKey(key => key + 1);
    const timer = setTimeout(retry, retryDelay(failures.current));
    window.addEventListener('online', retry);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('online', retry);
    };
  }, [phase]);

  if (phase.state === 'loading') return <OrderQueueSkeleton />;

  if (phase.state === 'error') {
    return (
      <main dir={direction} lang={language} className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">{text('Could not load the order board', 'تعذّر تحميل لوحة الطلبات')}</h1>
          <p className="mt-2 text-ink2">{text('Check your connection. We are trying again automatically.', 'تحقق من اتصالك. نعيد المحاولة تلقائيًا.')}</p>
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
    return <Join onLinked={() => setReloadKey((k) => k + 1)} />;
  }

  if (phase.state === 'pending') {
    return <ApplicationStatus staff={phase.staff} phase={phase.sub} />;
  }

  const { brands, initialOrders } = phase;
  const ctx = brands.find(brand => brand.restaurantId === selected) ?? brands[0];
  const mayToggleOpen = canToggleOpen(ctx.staffRole);
  const onConfirmed = (isOpen: boolean) => setPhase(current => current.state !== 'ready' ? current : ({
    ...current, brands: current.brands.map(brand => brand.restaurantId === ctx.restaurantId ? { ...brand, isOpen } : brand),
  }));
  const multi = brands.length > 1;

  return (
    <MerchantShell name={ctx.restaurantName} role={staffRoleLabel(ctx.staffRole)} page="orders"
      brands={brands} selected={ctx.restaurantId} onSelect={setSelected}
      action={ctx.isActive === false ? <span role="status">{text('Hidden and closed. Operations must publish before you open.', 'المطعم مخفي ومغلق. يجب أن ينشره فريق التشغيل قبل الفتح.')}</span> : <ManualIntake key={ctx.restaurantId} restaurantId={ctx.restaurantId} editable={mayToggleOpen} open={ctx.isOpen} onConfirmed={onConfirmed} />}>
      <div className="shift-controls" key={ctx.restaurantId}>
        <BusyPrep restaurantId={ctx.restaurantId} editable={mayToggleOpen} />
        <ServiceHours restaurantId={ctx.restaurantId} manualOpen={ctx.isOpen} editable={mayToggleOpen} />
        <a href="#shift-report">{text('Shift report', 'تقرير الوردية')}</a>
      </div>
      <h1 className="queue-title">{multi ? text('All restaurants', 'كل المطاعم') : text('Order board', 'لوحة الطلبات')}</h1>
      <OrderQueue context={brands[0]} brands={brands} initialOrders={initialOrders} />

      <section id="shift-report" key={'report-' + ctx.restaurantId}>
        <div className="merchant-title-row">
          <h2 dir="auto">{ctx.restaurantName}</h2>
          <TodayStrip restaurantId={ctx.restaurantId} />
          <a href="#workspace">{text('Back to orders','العودة للطلبات')}</a>
        </div>
        <div className="merchant-reports">
          <ScorecardCard restaurantId={ctx.restaurantId} />
          <TierStatusCard restaurantId={ctx.restaurantId} />
          {ctx.staffRole === 'owner' && <StatementsCard restaurantId={ctx.restaurantId} />}
          {mayToggleOpen && <PapersCard restaurantId={ctx.restaurantId} />}
        </div>
      </section>

      <footer className="merchant-footer">
        <LegalLinks />
      </footer>
    </MerchantShell>
  );
}
