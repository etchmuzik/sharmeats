'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { createRider, linkRestaurantOwner, resetRiderPassword, type AccountResult } from '@/lib/adminAccounts';
import { SignOutButton } from '../SignOutButton';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string };

interface Rider {
  id: string;
  name: string;
  phone: string;
  vehicle: string;
  plate: string;
  is_verified: boolean;
  is_active: boolean;
  status: string;
  last_ping_at: string | null;
}

interface Restaurant {
  id: string;
  name: string;
  is_active: boolean;
}

/** A login shown once, right after it is made. */
interface Issued {
  who: string;
  email: string;
  password: string | null;
}

const VEHICLES = [
  { value: 'scooter', label: 'Scooter' },
  { value: 'motorbike', label: 'Motorbike' },
  { value: 'bicycle', label: 'Bicycle' },
  { value: 'car', label: 'Car' },
];

function lastSeen(iso: string | null): string {
  if (!iso) return 'Never online';
  return `Last online ${new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/**
 * Riders & logins — admin only.
 *
 * Riders and restaurant owners sign in with an email and a password. This page
 * makes those logins (through the admin-accounts edge function, which checks
 * the admin role and second factor in the database first), approves riders so
 * they can go online, and shows each temporary password exactly once.
 */
export default function RidersPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [riders, setRiders] = useState<Rider[]>([]);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [busy, setBusy] = useState(false);

  const [rider, setRider] = useState({ name: '', phone: '', email: '', vehicle: 'motorbike', plate: '' });
  const [owner, setOwner] = useState({ email: '', restaurantId: '' });

  const load = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const [{ data: d, error: dErr }, { data: r, error: rErr }] = await Promise.all([
      supabase
        .from('drivers')
        .select('id, name, phone, vehicle, plate, is_verified, is_active, status, last_ping_at')
        .order('created_at', { ascending: false }),
      supabase.from('restaurants').select('id, name, is_active').order('name'),
    ]);
    if (dErr || rErr) {
      toast(safeDisplayError(dErr ?? rErr, { fallback: 'Could not load riders. Please try again.' }), 'error');
      return;
    }
    setRiders((d ?? []) as Rider[]);
    setRestaurants((r ?? []) as Restaurant[]);
  }, [toast]);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        router.replace('/login');
        return;
      }
      const { data: me } = await supabase.from('users').select('role, display_name').eq('id', session.user.id).single();
      if ((me?.role as string | undefined) !== 'admin') {
        if (!cancelled) setPhase({ state: 'unauthorized' });
        return;
      }
      await load();
      if (!cancelled) setPhase({ state: 'ready', displayName: me?.display_name ?? 'Admin' });
    })();
    return () => {
      cancelled = true;
    };
  }, [router, load]);

  const settle = async (res: AccountResult, who: string) => {
    if (!res.ok) {
      toast(res.message, 'error');
      return false;
    }
    setIssued({ who, email: res.email, password: res.password });
    await load();
    return true;
  };

  const addRider = async () => {
    setBusy(true);
    const res = await createRider(createSupabaseBrowserClient(), rider);
    if (await settle(res, rider.name.trim())) setRider({ name: '', phone: '', email: '', vehicle: 'motorbike', plate: '' });
    setBusy(false);
  };

  const newPassword = async (r: Rider) => {
    if (!window.confirm(`Give ${r.name} a new password? Their old one stops working.`)) return;
    setBusy(true);
    await settle(await resetRiderPassword(createSupabaseBrowserClient(), r.id), r.name);
    setBusy(false);
  };

  const addOwner = async () => {
    setBusy(true);
    const res = await linkRestaurantOwner(createSupabaseBrowserClient(), owner.email, owner.restaurantId);
    const name = restaurants.find((x) => x.id === owner.restaurantId)?.name ?? 'Restaurant';
    if (await settle(res, `${name} owner`)) setOwner({ email: '', restaurantId: '' });
    setBusy(false);
  };

  const setState = async (r: Rider, patch: { verified?: boolean; active?: boolean }) => {
    const { error } = await createSupabaseBrowserClient().rpc('admin_set_driver_state', {
      p_driver_id: r.id,
      p_verified: patch.verified ?? null,
      p_active: patch.active ?? null,
    });
    if (error) {
      toast(safeDisplayError(error, { fallback: 'Could not update this rider. Please try again.' }), 'error');
      return;
    }
    toast('Saved', 'success');
    await load();
  };

  if (phase.state === 'loading') {
    return (
      <main className="min-h-screen bg-bg">
        <header className="flex items-center justify-between border-b border-line bg-white px-6 py-4">
          <Skeleton className="h-5 w-40" />
        </header>
        <div className="mx-auto max-w-4xl space-y-3 p-6">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full" />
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
          <p className="mt-2 text-ink2">Riders and logins need an admin account.</p>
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

  const input = 'w-full rounded-lg border border-line px-3 py-2 text-sm';

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <div className="text-lg font-extrabold">Riders &amp; logins</div>
          <div className="text-xs text-ink3">Add riders and restaurant owners · {phase.displayName}</div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl space-y-6 p-6">
        {issued && (
          <div role="status" className="rounded-2xl border-2 border-green-300 bg-green-50 p-4">
            <div className="font-bold">Login for {issued.who}</div>
            <div className="mt-2 grid gap-1 text-sm">
              <div>
                Email: <span className="select-all font-mono">{issued.email}</span>
              </div>
              {issued.password ? (
                <div>
                  Temporary password: <span className="select-all font-mono">{issued.password}</span>
                </div>
              ) : (
                <div>They already had an account, so they keep their own password.</div>
              )}
            </div>
            {issued.password && (
              <p className="mt-2 text-xs text-ink2">
                This password is shown once. Give it to them in person or by phone, then close this box.
              </p>
            )}
            <button onClick={() => setIssued(null)} className="mt-3 rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-semibold">
              Close
            </button>
          </div>
        )}

        <section className="rounded-2xl border border-line bg-white p-4">
          <h2 className="font-bold">Add a rider</h2>
          <p className="mt-1 text-xs text-ink3">
            They sign in to the rider app with the email and password shown after you add them. Leave email empty and one is
            made from their phone number.
          </p>
          <form
            className="mt-3 grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void addRider();
            }}
          >
            <input className={input} placeholder="Full name" value={rider.name} onChange={(e) => setRider({ ...rider, name: e.target.value })} required />
            <input className={input} placeholder="Phone, e.g. +20 100 000 0000" value={rider.phone} onChange={(e) => setRider({ ...rider, phone: e.target.value })} required />
            <input className={input} placeholder="Email (optional)" type="email" value={rider.email} onChange={(e) => setRider({ ...rider, email: e.target.value })} />
            <select className={input} value={rider.vehicle} onChange={(e) => setRider({ ...rider, vehicle: e.target.value })} aria-label="Vehicle">
              {VEHICLES.map((v) => (
                <option key={v.value} value={v.value}>
                  {v.label}
                </option>
              ))}
            </select>
            <input className={input} placeholder="Plate number (optional)" value={rider.plate} onChange={(e) => setRider({ ...rider, plate: e.target.value })} />
            <button disabled={busy} className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
              Add rider
            </button>
          </form>
        </section>

        <section className="space-y-3">
          <h2 className="font-bold">Riders ({riders.length})</h2>
          {riders.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-line bg-white p-8 text-center text-ink3">No riders yet.</div>
          ) : (
            riders.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white p-4">
                <div>
                  <div className="font-bold">{r.name}</div>
                  <div className="text-sm text-ink2">
                    {r.phone || 'No phone'} · {r.vehicle}
                    {r.plate ? ` · ${r.plate}` : ''}
                  </div>
                  <div className="text-xs text-ink3">{lastSeen(r.last_ping_at)}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={'rounded-full px-2.5 py-1 text-xs font-bold ' + (r.is_verified ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700')}>
                    {r.is_verified ? 'Approved' : 'Waiting for approval'}
                  </span>
                  {!r.is_active && <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-bold text-ink2">Switched off</span>}
                  {r.is_verified ? (
                    <button onClick={() => setState(r, { verified: false })} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold">
                      Remove approval
                    </button>
                  ) : (
                    <button onClick={() => setState(r, { verified: true, active: true })} className="rounded-lg bg-green-600 px-3 py-1.5 text-sm font-bold text-white">
                      Approve
                    </button>
                  )}
                  <button onClick={() => setState(r, { active: !r.is_active })} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold">
                    {r.is_active ? 'Switch off' : 'Switch on'}
                  </button>
                  <button disabled={busy} onClick={() => newPassword(r)} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold disabled:opacity-50">
                    New password
                  </button>
                </div>
              </div>
            ))
          )}
        </section>

        <section className="rounded-2xl border border-line bg-white p-4">
          <h2 className="font-bold">Give a restaurant its login</h2>
          <p className="mt-1 text-xs text-ink3">
            The owner signs in at the restaurant dashboard to receive orders. If they already have an account with this email,
            it is linked and keeps its password.
          </p>
          <form
            className="mt-3 grid gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void addOwner();
            }}
          >
            <select className={input} value={owner.restaurantId} onChange={(e) => setOwner({ ...owner, restaurantId: e.target.value })} required aria-label="Restaurant">
              <option value="">Pick a restaurant</option>
              {restaurants.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {x.is_active ? '' : ' (hidden)'}
                </option>
              ))}
            </select>
            <input className={input} placeholder="Owner email" type="email" value={owner.email} onChange={(e) => setOwner({ ...owner, email: e.target.value })} required />
            <button disabled={busy} className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50 sm:col-span-2">
              Give login
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
