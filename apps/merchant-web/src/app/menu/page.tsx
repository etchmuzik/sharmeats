'use client';

/**
 * Own-restaurant menu editor. The RLS merchant policies on menu_sections/
 * menu_items/modifiers/modifier_options plus the menu_items trigger added by
 * migration 136 are the real guard — this page resolves WHICH restaurant,
 * decides what the caller's staff_role may be offered, and renders the same
 * MenuManager admin uses.
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { loadBrands } from '@/lib/brands';
import type { MerchantContext } from '@/lib/types';
import { canEditMenu, staffRoleLabel } from '@/lib/capabilities';
import { MenuManager } from './MenuManager';
import { MenyoConnection } from './MenyoConnection';
import { menyoVisible } from '@/lib/features';
import { useMerchantLanguage } from '../MerchantLanguage';
import { MerchantApplication, MerchantShell } from '../MerchantShell';
import { resolveOnboardingPhase } from '@/lib/onboarding';
import { Skeleton } from '../Skeleton';

type Phase =
  | { state: 'loading' }
  | { state: 'blocked' }
  // Applied and waiting for approval: approval needs a priced menu, so the owner can already write it.
  | { state: 'applying'; restaurantId: string; name: string; staffRole: string }
  | { state: 'error' } // [M2] transient fetch failure — retry, not "not approved"
  | { state: 'ready'; brands: MerchantContext[] };

export default function MerchantMenuPage() {
  const { text } = useMerchantLanguage();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [reloadKey, setReloadKey] = useState(0); // [M2] bump to retry the load
  const [selected, setSelected] = useState('');
  // Bumped after a Menyo sync so the editor re-reads the catalog it changed.
  const [menuKey, setMenuKey] = useState(0);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { router.replace('/login'); return; }
      const { brands, first } = await loadBrands(supabase, session.user.id);
      if (cancelled) return;
      setSelected(new URLSearchParams(window.location.search).get('brand') ?? '');
      const applying = first && ['submitted', 'rejected'].includes(resolveOnboardingPhase(first));
      setPhase(brands.length ? { state: 'ready', brands }
        : applying ? { state: 'applying', restaurantId: first.restaurant_id, name: first.restaurants.name, staffRole: first.staff_role }
          : { state: 'blocked' });
    })().catch(() => { if (!cancelled) setPhase({ state: 'error' }); });
    return () => {
      cancelled = true;
    };
  }, [router, reloadKey]);

  if (phase.state === 'loading') return <Skeleton />;
  if (phase.state === 'error') {
    return (
      <main className="mx-auto max-w-lg p-6 text-center">
        <h1 className="text-lg font-bold">Couldn&apos;t load the menu</h1>
        <p className="mt-2 text-sm text-ink2">Check your connection and try again.</p>
        <div className="mt-4 flex flex-col items-center gap-3">
          <button
            onClick={() => {
              setPhase({ state: 'loading' });
              setReloadKey((k) => k + 1);
            }}
            className="rounded-lg bg-accent px-6 py-2 text-sm font-semibold text-white"
          >
            Retry
          </button>
          <Link className="underline" href="/">Back to dashboard</Link>
        </div>
      </main>
    );
  }
  if (phase.state === 'blocked') {
    return (
      <main className="mx-auto max-w-lg p-6">
        <p className="text-sm">Menu editing unlocks once your restaurant is approved.</p>
        <Link className="underline" href="/">Back to dashboard</Link>
      </main>
    );
  }
  if (phase.state === 'applying') {
    return (
      <MerchantApplication signOut>
        <Link className="underline" href="/">{text('Back to your application', 'الرجوع إلى طلبك')}</Link>
        <h1 className="text-2xl font-extrabold" dir="auto">{phase.name}</h1>
        <p className="text-sm text-ink2">{text('Customers see this menu only after your restaurant is approved.', 'يرى العملاء هذه القائمة بعد الموافقة على مطعمك فقط.')}</p>
        <MenuManager restaurantId={phase.restaurantId} editable={canEditMenu(phase.staffRole)} />
      </MerchantApplication>
    );
  }
  const { brands } = phase;
  const ctx = brands.find(brand => brand.restaurantId === selected) ?? brands[0];
  const editable = canEditMenu(ctx.staffRole);
  return (
    <MerchantShell name={ctx.restaurantName} role={staffRoleLabel(ctx.staffRole)} page="menu"
      brands={brands} selected={ctx.restaurantId} onSelect={setSelected}>
      <div className="merchant-title-row"><h1>{text('Menu','القائمة')}</h1></div>
      {!editable && (
        <p className="mb-4 rounded-xl border border-line bg-white px-4 py-3 text-sm text-ink2">
          {text('You can change availability for dishes and choices. An owner or manager can edit prices and menu structure.', 'يمكنك تعديل توفر الأطباق والاختيارات. يمكن للمالك أو المدير تعديل الأسعار وأقسام القائمة.')}
        </p>
      )}
      {menyoVisible() && (
        <MenyoConnection key={ctx.restaurantId}
          restaurantId={ctx.restaurantId}
          canManage={editable}
          onMenuChanged={() => setMenuKey((k) => k + 1)}
        />
      )}
      <MenuManager key={`${ctx.restaurantId}-${menuKey}`} restaurantId={ctx.restaurantId} editable={editable} />
    </MerchantShell>
  );
}
