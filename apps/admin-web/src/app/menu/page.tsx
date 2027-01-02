'use client';

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { Restaurant } from '@/lib/types';
import { SignOutButton } from '../SignOutButton';
import { Icon } from '../Icon';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';
import { safeDisplayError } from '@/lib/displayError';
import { RESTAURANT_REFUSED } from './RestaurantAccess';
import { RestaurantEditor } from './RestaurantEditor';
import type { MenuGuard } from './MenuManager';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string };

/**
 * Menu manager root — edit restaurants + menus live, no app rebuild needed.
 *
 * Same client-side auth gate as the dispatch board (page.tsx): admin only
 * (writes are RLS-gated to auth_role()='admin'). Lists every restaurant;
 * selecting one opens the full editor. Changes hit Supabase directly and are
 * visible in the customer app immediately.
 */
export default function MenuPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const menuGuard = useRef<MenuGuard>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Preselect from ?restaurant=<id> (onboarding queue's "Seed menu" link).
  // Reads window.location.search directly in a mount effect rather than
  // next/navigation's useSearchParams — this is a client-only static export,
  // and useSearchParams requires a <Suspense> boundary at build time that the
  // rest of this app doesn't use.
  useEffect(() => {
    const preselect = new URLSearchParams(window.location.search).get('restaurant');
    if (preselect) setSelectedId(preselect);
  }, []);

  const loadRestaurants = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    // `featured_manual` is editorial-only. The RPC both verifies the stored
    // admin role and returns this exact editor projection without widening the
    // shared authenticated table grant used by customers and merchants.
    const [{ data, error }, removed] = await Promise.all([
      supabase.rpc('admin_restaurant_editor_list'),
      supabase.rpc('admin_removed_partners', { p_kind: 'restaurant' }),
    ]);
    if (error || removed.error) {
      toast('Could not load restaurants', 'error');
      return;
    }
    setDeletedIds(new Set((removed.data ?? []) as string[]));
    setRestaurants((data as Restaurant[]) ?? []);
  }, [toast]);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;

    (async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) {
        router.replace('/login');
        return;
      }
      const { data: me } = await supabase
        .from('users')
        .select('role, display_name')
        .eq('id', session.user.id)
        .single();
      // Menu writes need admin (RLS). Dispatchers can view the board but not edit menus.
      if ((me?.role as string | undefined) !== 'admin') {
        if (!cancelled) setPhase({ state: 'unauthorized' });
        return;
      }
      await loadRestaurants();
      if (!cancelled) setPhase({ state: 'ready', displayName: me?.display_name ?? 'Admin' });
    })();

    return () => {
      cancelled = true;
    };
  }, [router, loadRestaurants]);

  const listed = restaurants.filter((r) => !deletedIds.has(r.id));
  const selected = listed.find((r) => r.id === selectedId) ?? null;

  if (phase.state === 'loading') {
    return (
      <main className="min-h-screen bg-bg">
        <header className="flex items-center justify-between border-b border-line bg-white px-6 py-4">
          <Skeleton className="h-5 w-40" />
        </header>
        <div className="mx-auto max-w-4xl space-y-3 p-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      </main>
    );
  }

  if (phase.state === 'unauthorized') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">Admin only</h1>
          <p className="mt-2 text-ink2">Editing restaurants and menus requires an admin account.</p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/" className="rounded-lg border border-line px-4 py-2 text-sm font-semibold">
              Back to dispatch
            </Link>
            <SignOutButton />
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div className="flex items-center gap-4">
          {selected ? (
            <button
              onClick={() => {
                if (!menuGuard.current || menuGuard.current.canLeave()) setSelectedId(null);
              }}
              className="flex items-center gap-1 text-sm font-semibold text-ink2 hover:text-ink"
            >
              <Icon name="back" size={16} /> All restaurants
            </button>
          ) : (
            <Link href="/" className="flex items-center gap-1 text-sm font-semibold text-ink2 hover:text-ink">
              <Icon name="back" size={16} /> Dispatch
            </Link>
          )}
          <div>
            <div className="text-lg font-extrabold">
              Menu
            </div>
            <div className="text-xs text-ink3">
              {selected ? selected.name : 'Restaurants & menus'} · {phase.displayName}
            </div>
          </div>
        </div>
      </header>

      {selected ? (
        <RestaurantEditor
          key={selected.id}
          menuGuard={menuGuard}
          restaurant={selected}
          onSaved={loadRestaurants}
          onDeleted={() => {
            setSelectedId(null);
            loadRestaurants();
          }}
        />
      ) : (
        <RestaurantList
          restaurants={listed}
          deleted={restaurants.filter((r) => deletedIds.has(r.id))}
          onRestored={loadRestaurants}
          onSelect={setSelectedId}
          onCreated={async (id) => {
            await loadRestaurants();
            setSelectedId(id);
          }}
        />
      )}
    </main>
  );
}

function RestaurantList({
  restaurants,
  deleted,
  onRestored,
  onSelect,
  onCreated,
}: {
  restaurants: Restaurant[];
  /** Hidden by an admin, with their records kept. */
  deleted: Restaurant[];
  onRestored: () => Promise<void>;
  onSelect: (id: string) => void;
  onCreated: (id: string) => void;
}) {
  const { toast } = useToast();
  const [creating, setCreating] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [restoring, setRestoring] = useState(false);

  const restore = async (r: Restaurant) => {
    if (restoring) return;
    setRestoring(true);
    const { error } = await createSupabaseBrowserClient().rpc('admin_restore_restaurant', { p_id: r.id });
    if (error) toast(safeDisplayError(error, { fallback: 'Could not restore this restaurant. Refresh and try again.', known: RESTAURANT_REFUSED }), 'error');
    else { toast(`${r.name} is back in the list, still hidden from customers.`, 'success'); await onRestored(); }
    setRestoring(false);
  };

  const createRestaurant = async () => {
    if (creating) return;
    setCreating(true);
    const supabase = createSupabaseBrowserClient();
    // Minimal valid row — required NOT NULL/no-default fields: name, cover_image, zone, slug.
    const stamp = Date.now().toString(36);
    const { data, error } = await supabase
      .from('restaurants')
      .insert({
        name: 'New restaurant',
        slug: `new-restaurant-${stamp}`,
        cover_image: 'https://placehold.co/800x600?text=Cover',
        zone: 'naama',
        is_open: false,
        is_active: false, // hidden from customers until you fill it in + activate
      })
      .select('id')
      .single();
    setCreating(false);
    if (error || !data) {
      toast(error?.message ?? 'Could not create restaurant', 'error');
      return;
    }
    toast('Restaurant created — fill in the details', 'success');
    onCreated(data.id as string);
  };

  return (
    <div className="mx-auto max-w-4xl p-6">
      <div className="mb-4 flex items-center justify-between">
        <div className="text-sm text-ink2">{restaurants.length} restaurants</div>
        <button
          onClick={createRestaurant}
          disabled={creating}
          className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-sm font-bold text-white disabled:opacity-60"
        >
          <Icon name="plus" size={16} /> New restaurant
        </button>
      </div>

      <div className="overflow-hidden rounded-2xl border border-line bg-white">
        {restaurants.map((r, i) => (
          <button
            key={r.id}
            onClick={() => onSelect(r.id)}
            className={`flex w-full items-center gap-4 px-4 py-3 text-left hover:bg-bg ${
              i < restaurants.length - 1 ? 'border-b border-line' : ''
            }`}
          >
            <div
              className="h-12 w-12 flex-shrink-0 rounded-lg bg-sand bg-cover bg-center"
              style={{ backgroundImage: `url(${r.cover_image})` }}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate font-bold">{r.name}</span>
                {!r.is_active && (
                  <span className="rounded bg-sand px-1.5 py-0.5 text-[10px] font-bold uppercase text-ink3">
                    Hidden
                  </span>
                )}
                {!r.is_open && r.is_active && (
                  <span className="rounded bg-red/10 px-1.5 py-0.5 text-[10px] font-bold uppercase text-red">
                    Closed
                  </span>
                )}
              </div>
              <div className="truncate text-xs text-ink3">
                {r.cuisine_label || r.cuisines.join(', ') || '—'} · {r.zone}
              </div>
            </div>
            <Icon name="chevronRight" size={18} className="flex-shrink-0 text-ink3" />
          </button>
        ))}
        {restaurants.length === 0 && (
          <div className="px-4 py-10 text-center text-ink3">
            No restaurants yet. Create your first one.
          </div>
        )}
      </div>
      {deleted.length > 0 && <div className="mt-4 space-y-2">
        <button type="button" aria-expanded={showDeleted} className="text-sm underline" onClick={() => setShowDeleted(!showDeleted)}>
          {showDeleted ? 'Hide deleted restaurants' : `Show deleted restaurants (${deleted.length})`}
        </button>
        {showDeleted && deleted.map((r) => (
          <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-line bg-white px-4 py-3">
            <span className="font-bold">{r.name}</span>
            <button type="button" disabled={restoring} aria-label={`Restore ${r.name}`} onClick={() => void restore(r)} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold disabled:opacity-50">Restore</button>
          </div>
        ))}
      </div>}
    </div>
  );
}
