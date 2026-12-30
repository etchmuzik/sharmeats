'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { createRider, resetRiderPassword, readyForApproval, RIDER_DOCUMENTS, type RiderReadiness, type AccountResult } from '@/lib/adminAccounts';
import { SignOutButton } from '../SignOutButton';
import { type ReadyResult, ResultMessageBar } from '../ResultMessageBar';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';
import RiderApplicationQueue, { type RiderApplication } from './RiderApplicationQueue';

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
  readiness?: RiderReadiness;
}

/** A login shown once, right after it is made. */
interface Issued {
  who: string;
  email: string;
  password: string;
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
 * Riders sign in with an email and a password. This page
 * makes those logins (through the admin-accounts edge function, which checks
 * the admin role and second factor in the database first), approves riders so
 * they can go online, and shows each temporary password exactly once.
 */
export default function RidersPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [riders, setRiders] = useState<Rider[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [result, setResult] = useState<ReadyResult | null>(null);
  const [busy, setBusy] = useState(false);

  const [rider, setRider] = useState({ name: '', phone: '', email: '', vehicle: 'motorbike', plate: '' });
  const [application, setApplication] = useState<RiderApplication | null>(null);
  const [applicationRefresh, setApplicationRefresh] = useState(0);
  // The login and the ready message appear at the top. On a phone that is out of
  // sight when the button pressed was further down.
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => { if (issued || result) outcome.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); }, [issued, result]);

  const load = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const [profiles, checks] = await Promise.all([
      supabase
        .from('drivers')
        .select('id, name, phone, vehicle, plate, is_verified, is_active, status, last_ping_at')
        .order('created_at', { ascending: false }),
      supabase.rpc('admin_rider_readiness'),
    ]);
    if (profiles.error || checks.error) {
      setRiders([]);
      setLoadFailed(true);
      toast(safeDisplayError(profiles.error ?? checks.error, { fallback: 'Could not verify rider access. Refresh or sign in with your authenticator.' }), 'error');
      return;
    }
    setLoadFailed(false);
    const readiness = new Map(((checks.data ?? []) as RiderReadiness[]).map(row => [row.driver_id, row]));
    setRiders(((profiles.data ?? []) as Rider[]).map(row => ({ ...row, readiness: readiness.get(row.id) })));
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
      await load();
      return false;
    }
    setIssued({ who, email: res.email, password: res.password });
    await load();
    return true;
  };

  const addRider = async () => {
    setIssued(null);
    setResult(null);
    setBusy(true);
    const supabase = createSupabaseBrowserClient();
    const res = await createRider(supabase, rider);
    if (res.ok && application) {
      try {
        if (!res.driverId) throw new Error('No rider receipt');
        const { error } = await supabase.rpc('admin_link_rider_application', { p_application_id: application.application_id, p_driver_id: res.driverId });
        if (error) throw error;
      } catch { toast('Rider login created, but application link not confirmed. Refresh and link the matching rider; do not create another login.', 'error'); }
    }
    if (await settle(res, rider.name.trim())) { setResult({ who: rider.name.trim(), phone: rider.phone, message: { kind: 'rider_login' } }); setRider({ name: '', phone: '', email: '', vehicle: 'motorbike', plate: '' }); setApplication(null); }
    setApplicationRefresh(version => version + 1);
    setBusy(false);
  };

  const newPassword = async (r: Rider) => {
    if (!window.confirm(`Give ${r.name} a new password? Their old one stops working.`)) return;
    setIssued(null);
    setBusy(true);
    await settle(await resetRiderPassword(createSupabaseBrowserClient(), r.id), r.name);
    setBusy(false);
  };

  const setState = async (r: Rider, patch: { verified?: boolean; active?: boolean }) => {
    if (busy || ((patch.verified || (patch.active && r.is_verified)) && !readyForApproval(r.readiness))) return;
    setBusy(true);
    setResult(null);
    const { error } = await createSupabaseBrowserClient().rpc('admin_set_driver_state', {
      p_driver_id: r.id,
      p_verified: patch.verified ?? null,
      p_active: patch.active ?? null,
    });
    if (error) {
      toast(error.message?.includes('KYC_INCOMPLETE') ? 'All three current documents must be approved first.' :
        safeDisplayError(error, { fallback: 'Could not confirm the update. Check the rider’s current status.' }), 'error');
    } else {
      toast('Saved', 'success');
      if (patch.verified) setResult({ who: r.name, phone: r.phone, message: { kind: 'rider_approved' } });
    }
    await load();
    setApplicationRefresh(version => version + 1);
    setBusy(false);
  };

  const copyLogin = async (login: Issued) => {
    try {
      await navigator.clipboard.writeText(`Email: ${login.email}\nPassword: ${login.password}`);
      toast('Copied. Send it to the rider only, then close this box.', 'success');
    } catch { toast('Could not copy. Select the text instead.', 'error'); }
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
  const clearApplication = () => { setApplication(null); setRider({ name: '', phone: '', email: '', vehicle: 'motorbike', plate: '' }); };
  const loginForm = (
    <form
      className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void addRider();
      }}
    >
      <input className={input} placeholder="Full name" value={rider.name} onChange={(e) => setRider({ ...rider, name: e.target.value })} required />
      <input className={input} type="tel" aria-label="Egyptian mobile number" placeholder="Egyptian mobile number" value={rider.phone} onChange={(e) => setRider({ ...rider, phone: e.target.value })} required />
      <input className={input} placeholder="Email (optional)" type="email" value={rider.email} onChange={(e) => setRider({ ...rider, email: e.target.value })} />
      <select className={input} value={rider.vehicle} onChange={(e) => setRider({ ...rider, vehicle: e.target.value })} aria-label="Vehicle">
        {VEHICLES.map((v) => (
          <option key={v.value} value={v.value}>
            {v.label}
          </option>
        ))}
      </select>
      <input className={input} placeholder="Plate number (optional)" value={rider.plate} onChange={(e) => setRider({ ...rider, plate: e.target.value })} />
      <button disabled={busy || loadFailed} className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
        {application ? 'Make login' : 'Add rider'}
      </button>
    </form>
  );

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <div className="text-lg font-extrabold">Riders &amp; logins</div>
          <div className="text-xs text-ink3">Manage rider access · {phase.displayName}</div>
        </div>
      </header>

      <div className="mx-auto max-w-4xl space-y-6 p-6">
        <div ref={outcome} className="scroll-mt-28 space-y-6 empty:hidden">
        {issued && (
          <div role="status" className="rounded-2xl border-2 border-green-300 bg-green-50 p-4">
            <div className="font-bold">Login for {issued.who}</div>
            <div className="mt-2 grid gap-1 text-sm">
              <div>
                Email: <span className="select-all font-mono">{issued.email}</span>
              </div>
              <div>Temporary password: <span className="select-all font-mono">{issued.password}</span></div>
            </div>
            <p className="mt-2 text-xs text-ink2">
              Verify the rider’s identity before handing over the login privately. This password is shown once. No invitation was sent.
            </p>
            <button onClick={() => void copyLogin(issued)} className="me-2 mt-3 rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-semibold">
              Copy both
            </button>
            <button onClick={() => setIssued(null)} className="mt-3 rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-semibold">
              Close
            </button>
          </div>
        )}

        {result && <ResultMessageBar result={result} onClose={() => setResult(null)} />}
        </div>

        <RiderApplicationQueue refreshToken={applicationRefresh} disabled={busy || loadFailed} onResult={setResult} onProvision={app => {
          setApplication(app); setRider({ name:app.full_name,phone:app.phone,vehicle:app.vehicle,email:'',plate:'' });
        }} loginForm={app => app.application_id !== application?.application_id ? null : (
          <div className="rounded-lg border border-line p-3">
            <p className="text-sm font-semibold">Accepted. Next: make {app.full_name}’s login.</p>
            <p className="mt-1 text-xs text-ink2">Check the details, then press Make login. The email and password show once at the top, ready to copy.</p>
            {loginForm}
            <button type="button" disabled={busy} className="mt-3 text-sm underline" onClick={clearApplication}>Not now</button>
          </div>
        )} />

        {!application && <section className="rounded-2xl border border-line bg-white p-4">
          <h2 className="font-bold">Add a rider</h2>
          <p className="mt-1 text-xs text-ink3">
            Confirm the applicant’s WhatsApp number, vehicle and access to the Driver app. Check existing riders first.
            Leave email blank to issue a login based on the Egyptian mobile number. Give the rider their email and password privately.
            Have them sign in, upload all three documents in the app and wait for dispatch approval.
            Before their first shift, check background location and test delivery alerts on their phone.
          </p>
          {loginForm}
        </section>}

        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-bold">Riders ({riders.length})</h2>
            <Link className="text-sm underline" href="/kyc">Review documents</Link>
            <button disabled={busy} className="rounded-lg border border-line px-3 py-2 text-sm" onClick={load}>Refresh</button>
          </div>
          {loadFailed ? (
            <p role="alert">Could not load rider checks. Refresh or sign in again.</p>
          ) : riders.length === 0 ? (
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
                  <ul className="mt-2 text-xs text-ink2">
                    {(Object.keys(RIDER_DOCUMENTS) as Array<keyof typeof RIDER_DOCUMENTS>).map(key => (
                      <li key={key}>{RIDER_DOCUMENTS[key]} · {r.readiness?.documents[key] ?? 'missing'}</li>
                    ))}
                  </ul>
                  {!r.readiness?.login_ok && <div className="text-sm text-amber-800">Check the confirmed rider login.</div>}
                  {!r.readiness?.documents_ok && <div className="text-sm text-amber-800">Three current files need verified approval.</div>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={'rounded-full px-2.5 py-1 text-xs font-bold ' + (r.is_verified && readyForApproval(r.readiness) ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700')}>
                    {r.is_verified && readyForApproval(r.readiness) ? 'Approved' : 'Waiting for approval'}
                  </span>
                  {!r.is_active && <span className="rounded-full bg-gray-100 px-2.5 py-1 text-xs font-bold text-ink2">Switched off</span>}
                  {r.is_verified ? (
                    <button disabled={busy} onClick={() => setState(r, { verified: false })} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold">
                      Remove approval
                    </button>
                  ) : (
                    <button disabled={busy || !readyForApproval(r.readiness)} onClick={() => setState(r, { verified: true, active: true })} className="rounded-lg bg-green-600 disabled:cursor-not-allowed disabled:opacity-40 px-3 py-1.5 text-sm font-bold text-white">
                      Approve
                    </button>
                  )}
                  <button disabled={busy || (!r.is_active && r.is_verified && !readyForApproval(r.readiness))} onClick={() => setState(r, { active: !r.is_active })} className="rounded-lg disabled:opacity-40 border border-line px-3 py-1.5 text-sm font-semibold">
                    {r.is_active ? 'Switch off' : 'Switch on'}
                  </button>
                  <button disabled={busy || !r.is_active || !r.readiness?.login_ok} onClick={() => newPassword(r)} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold disabled:opacity-50">
                    New password
                  </button>
                </div>
              </div>
            ))
          )}
        </section>

        <section className="rounded-2xl border border-line bg-white p-4">
          <h2 className="font-bold">Restaurant access</h2>
          <p className="mt-1 text-sm text-ink2">
            Owners register and confirm their own email at <a className="underline" href="https://merchant.sharmeats.online/signup/">merchant signup</a>.
            Review <Link className="underline" href="/claims">existing restaurant claims</Link> or <Link className="underline" href="/onboarding">new applications</Link> after checking authority, documents, menu and payout details.
          </p>
        </section>
      </div>
    </main>
  );
}
