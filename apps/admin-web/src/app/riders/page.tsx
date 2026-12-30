'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { createRider, newLogin, readyForApproval, RIDER_DOCUMENTS, type RiderReadiness, type AccountResult } from '@/lib/adminAccounts';
import { linkIsOpen, signInProblem, type LoginStatus } from '@/lib/loginLinks';
import { InviteLinks } from '@/components/InviteLinks';
import { LoginCard, type Issued } from '@/components/LoginCard';
import { SignOutButton } from '../SignOutButton';
import { type ReadyResult, ResultMessageBar } from '../ResultMessageBar';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';
import { CHANGE_REFUSED, EditDriver, VEHICLES, type Details } from './EditDriver';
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
  login?: LoginStatus;
}

type NewRider = { name: string; phone: string; email: string; vehicle: string; plate: string };
const EMPTY: NewRider = { name: '', phone: '', email: '', vehicle: 'motorbike', plate: '' };

function lastSeen(iso: string | null): string {
  if (!iso) return 'Never online';
  return `Last online ${new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/** The one thing that has to happen next, and who has to do it. */
export function nextForRider(r: Pick<Rider, 'is_active' | 'is_verified' | 'last_ping_at' | 'readiness' | 'login'>): string {
  if (!r.is_active) return 'Switched off.';
  const problem = signInProblem(r.login);
  if (problem) return problem;
  const documents = r.readiness?.documents ?? {};
  const theirs = (Object.keys(RIDER_DOCUMENTS) as Array<keyof typeof RIDER_DOCUMENTS>).filter(key => !documents[key] || documents[key] === 'rejected');
  if (theirs.length) return `Before their first delivery they still send: ${theirs.map(key => RIDER_DOCUMENTS[key].toLowerCase()).join(', ')}.`;
  if (!readyForApproval(r.readiness)) return 'Waiting for you: check their documents.';
  if (!r.is_verified) return 'Waiting for you: press Approve.';
  return r.last_ping_at ? 'Ready to work.' : 'Approved. They have not gone online yet.';
}

/**
 * Riders & logins — admin only.
 *
 * One press makes a login (through the admin-accounts edge function, which
 * checks the admin and the authenticator code in the database first) and a
 * message with a private link to send. The password exists only on the page
 * behind that link, or here once when the rider is standing next to the admin.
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
  const [removed, setRemoved] = useState<Set<string>>(new Set());
  const [showRemoved, setShowRemoved] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const [rider, setRider] = useState(EMPTY);
  const [applicationRefresh, setApplicationRefresh] = useState(0);
  // The login and the ready message appear at the top. On a phone that is out of
  // sight when the button pressed was further down.
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => { if (issued || result) outcome.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); }, [issued, result]);

  const load = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const [profiles, checks, hidden, logins] = await Promise.all([
      supabase
        .from('drivers')
        .select('id, name, phone, vehicle, plate, is_verified, is_active, status, last_ping_at')
        .order('created_at', { ascending: false }),
      supabase.rpc('admin_rider_readiness'),
      supabase.rpc('admin_removed_partners', { p_kind: 'driver' }),
      supabase.rpc('admin_login_status', { p_kind: 'driver' }),
    ]);
    if (profiles.error || checks.error || hidden.error || logins.error) {
      setRiders([]);
      setLoadFailed(true);
      toast(safeDisplayError(profiles.error ?? checks.error ?? hidden.error ?? logins.error, { fallback: 'Could not verify rider access. Refresh or sign in with your authenticator.' }), 'error');
      return;
    }
    setLoadFailed(false);
    const readiness = new Map(((checks.data ?? []) as RiderReadiness[]).map(row => [row.driver_id, row]));
    const signIns = new Map(((logins.data ?? []) as LoginStatus[]).map(row => [row.record_id, row]));
    setRemoved(new Set((hidden.data ?? []) as string[]));
    setRiders(((profiles.data ?? []) as Rider[]).map(row => ({ ...row, readiness: readiness.get(row.id), login: signIns.get(row.id) })));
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

  const settle = async (res: AccountResult, who: string, phone: string, id?: string) => {
    if (!res.ok) toast(res.message, 'error');
    else setIssued({ kind: 'driver', who, phone, recordId: id ?? res.driverId ?? '', email: res.email, linkToken: res.linkToken, password: res.password });
    await load();
    return res.ok;
  };

  /** Makes the login, and ties it to the request it came from. */
  const addRider = async (details: NewRider, application?: RiderApplication) => {
    setIssued(null);
    setResult(null);
    setBusy(true);
    const supabase = createSupabaseBrowserClient();
    const res = await createRider(supabase, details);
    if (res.ok && application) {
      try {
        if (!res.driverId) throw new Error('No rider receipt');
        const { error } = await supabase.rpc('admin_link_rider_application', { p_application_id: application.application_id, p_driver_id: res.driverId });
        if (error) throw error;
      } catch { toast('Rider login created, but application link not confirmed. Refresh and link the matching rider; do not create another login.', 'error'); }
    }
    if (await settle(res, details.name.trim(), details.phone) && !application) setRider(EMPTY);
    setApplicationRefresh(version => version + 1);
    setBusy(false);
  };

  const giveLogin = async (r: Pick<Rider, 'id' | 'name' | 'phone'>, how: 'link' | 'show') => {
    setIssued(null);
    setBusy(true);
    await settle(await newLogin(createSupabaseBrowserClient(), { kind: 'driver', recordId: r.id }, how), r.name, r.phone, r.id);
    setBusy(false);
  };
  const newLink = (r: Rider) => {
    // Someone who never signed in has nothing to lose, so there is nothing to ask.
    if (r.login?.signed_in_at && !window.confirm(`Make a new login for ${r.name}? Their old password stops working and they are signed out until they use the new link.`)) return;
    void giveLogin(r, 'link');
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

  /** Runs one change, says how it went, and shows the lists as they now stand. */
  const change = async (rpc: string, args: Record<string, unknown>, done: (data: unknown) => string) => {
    setBusy(true);
    setResult(null);
    const { data, error } = await createSupabaseBrowserClient().rpc(rpc, args);
    if (error) toast(safeDisplayError(error, { fallback: 'Could not confirm the change. Refresh and check before trying again.', known: CHANGE_REFUSED }), 'error');
    else { toast(done(data), 'success'); setEditing(null); }
    await load();
    setApplicationRefresh(version => version + 1);
    setBusy(false);
  };

  /** What the driver is in the middle of, read fresh before a step that stops them. */
  const facts = async (r: Rider) => {
    const { data, error } = await createSupabaseBrowserClient().rpc('admin_driver_delete_preview', { p_id: r.id });
    if (!error && data) return data as { live_job: boolean; cash_egp: number; keeps_records: boolean };
    toast(safeDisplayError(error, { fallback: 'Could not check this driver. Refresh and try again.', known: CHANGE_REFUSED }), 'error');
    return null;
  };

  const save = (r: Rider, next: Details) => change('admin_edit_driver',
    { p_id: r.id, p_name: next.name, p_phone: next.phone, p_vehicle: next.vehicle, p_plate: next.plate ?? '' },
    data => (data as { approval_removed?: boolean } | null)?.approval_removed
      ? 'Saved. Check the details against their documents, then press Approve again.' : 'Saved.');

  const remove = async (r: Rider) => {
    if (busy) return;
    setBusy(true);
    const now = await facts(r);
    setBusy(false);
    if (!now) return;
    if (now.live_job) { toast(CHANGE_REFUSED.DRIVER_ON_JOB, 'error'); return; }
    if (Number(now.cash_egp) !== 0) { toast(CHANGE_REFUSED.DRIVER_HOLDS_CASH, 'error'); return; }
    if (!window.confirm(now.keeps_records
      ? `Delete ${r.name}? They have documents, orders or money records, so they are switched off and hidden instead of erased. You can restore them later.`
      : `Delete ${r.name}? They have no orders or documents, so their record and driver login are erased for good.`)) return;
    await change('admin_delete_driver', { p_id: r.id }, data => (data as { result?: string } | null)?.result === 'deleted'
      ? `${r.name} was erased.` : `${r.name} was switched off and hidden. Their records are kept.`);
  };

  const switchOff = async (r: Rider) => {
    if (busy) return;
    setBusy(true);
    const now = await facts(r);
    setBusy(false);
    if (!now) return;
    const warnings = [now.live_job && 'They have an order right now.', Number(now.cash_egp) !== 0 && `They have EGP ${now.cash_egp} of cash not settled.`].filter(Boolean);
    if (warnings.length && !window.confirm(`${warnings.join(' ')} Switch off ${r.name} anyway? They get no new orders.`)) return;
    await setState(r, { active: false });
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
  const loginForm = (
    <form
      className="mt-3 grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void addRider(rider);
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
        Generate login
      </button>
    </form>
  );

  const listed = riders.filter(r => !removed.has(r.id));
  const deleted = riders.filter(r => removed.has(r.id));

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
        {issued && <LoginCard key={issued.linkToken ?? issued.password} issued={issued} busy={busy} onClose={() => setIssued(null)}
          onShowHere={() => void giveLogin({ id: issued.recordId, name: issued.who, phone: issued.phone ?? '' }, 'show')} />}

        {result && <ResultMessageBar result={result} onClose={() => setResult(null)} />}
        </div>

        <InviteLinks kind="driver" />

        <RiderApplicationQueue refreshToken={applicationRefresh} deletedDrivers={removed} disabled={busy || loadFailed} onResult={setResult}
          onProvision={app => void addRider({ name: app.full_name, phone: app.phone, vehicle: app.vehicle, email: '', plate: '' }, app)} />

        <section className="rounded-2xl border border-line bg-white p-4">
          <h2 className="font-bold">Add a rider yourself</h2>
          <p className="mt-1 text-xs text-ink3">
            For someone who did not apply online. Check their identity and mobile number first. Their mobile number becomes their login.
            Before their first shift, check background location and test delivery alerts on their phone.
          </p>
          {loginForm}
        </section>

        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-bold">Riders ({listed.length})</h2>
            <Link className="text-sm underline" href="/kyc">Review documents</Link>
            <button disabled={busy} className="rounded-lg border border-line px-3 py-2 text-sm" onClick={load}>Refresh</button>
          </div>
          {loadFailed ? (
            <p role="alert">Could not load rider checks. Refresh or sign in again.</p>
          ) : listed.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-line bg-white p-8 text-center text-ink3">No riders yet.</div>
          ) : (
            listed.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-white p-4">
                <div>
                  <div className="font-bold">{r.name}</div>
                  <div className="text-sm text-ink2">
                    {r.phone || 'No phone'} · {r.vehicle}
                    {r.plate ? ` · ${r.plate}` : ''}
                  </div>
                  <div className="text-xs text-ink3">{lastSeen(r.last_ping_at)}</div>
                  <p className="mt-1 text-sm font-semibold">{nextForRider(r)}</p>
                  <ul className="mt-2 text-xs text-ink2">
                    {(Object.keys(RIDER_DOCUMENTS) as Array<keyof typeof RIDER_DOCUMENTS>).map(key => (
                      <li key={key}>{RIDER_DOCUMENTS[key]} · {r.readiness?.documents[key] ?? 'missing'}</li>
                    ))}
                  </ul>
                  {!r.readiness?.login_ok && <div className="text-sm text-amber-800">Check the confirmed rider login.</div>}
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
                  <button disabled={busy || (!r.is_active && r.is_verified && !readyForApproval(r.readiness))} onClick={() => void (r.is_active ? switchOff(r) : setState(r, { active: true }))} className="rounded-lg disabled:opacity-40 border border-line px-3 py-1.5 text-sm font-semibold">
                    {r.is_active ? 'Switch off' : 'Switch on'}
                  </button>
                  <button disabled={busy || !r.is_active || !r.readiness?.login_ok} aria-label={`New login link for ${r.name}`} onClick={() => newLink(r)}
                    className={'rounded-lg px-3 py-1.5 text-sm disabled:opacity-50 ' + (signInProblem(r.login) ? 'bg-ink font-bold text-white' : 'border border-line font-semibold')}>
                    New login link
                  </button>
                  {linkIsOpen(r.login) && <button disabled={busy} aria-label={`Cancel the login link of ${r.name}`} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
                    onClick={() => { setIssued(null); void change('admin_cancel_login_link', { p_profile_id: r.login!.profile_id }, () => 'Link cancelled. Make a new one when they need it.'); }}>
                    Cancel link
                  </button>}
                  <button disabled={busy} aria-label={`Edit ${r.name}`} onClick={() => setEditing(editing === r.id ? null : r.id)} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold disabled:opacity-50">
                    Edit
                  </button>
                  <button disabled={busy} aria-label={`Delete ${r.name}`} onClick={() => void remove(r)} className="rounded-lg border border-red px-3 py-1.5 text-sm font-semibold text-red disabled:opacity-50">
                    Delete
                  </button>
                </div>
                {editing === r.id && <EditDriver who={r.name} busy={busy} start={{ name: r.name, phone: r.phone, vehicle: r.vehicle, plate: r.plate ?? '' }}
                  note={(r.is_verified ? 'Changing the name, vehicle or plate removes their approval until you check the documents again. ' : '') + 'Their sign-in email and password stay the same.'}
                  onSave={next => void save(r, next)} onCancel={() => setEditing(null)} />}
              </div>
            ))
          )}
          {!loadFailed && deleted.length > 0 && <div className="space-y-2">
            <button type="button" aria-expanded={showRemoved} className="text-sm underline" onClick={() => setShowRemoved(!showRemoved)}>
              {showRemoved ? 'Hide deleted drivers' : `Show deleted drivers (${deleted.length})`}
            </button>
            {showRemoved && deleted.map(r => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-line bg-white p-4">
                <div><div className="font-bold">{r.name}</div><div className="text-sm text-ink2">{r.phone || 'No phone'} · records kept</div></div>
                <button disabled={busy} aria-label={`Restore ${r.name}`} className="rounded-lg border border-line px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
                  onClick={() => void change('admin_restore_driver', { p_id: r.id }, () => `${r.name} is back in the list, switched off and not approved.`)}>Restore</button>
              </div>
            ))}
          </div>}
        </section>

        <section className="rounded-2xl border border-line bg-white p-4">
          <h2 className="font-bold">Restaurant access</h2>
          <p className="mt-1 text-sm text-ink2">
            Owners register and confirm their own email at <a className="underline" href="https://merchant.sharmeats.online/signup/">merchant signup</a>.
            Review <Link className="underline" href="/claims">existing restaurant claims</Link> or <Link className="underline" href="/onboarding">new applications</Link> after checking authority, documents, menu and payout details.
            To edit or delete a restaurant or one of its logins, open it in <Link className="underline" href="/menu">Menu</Link>.
          </p>
        </section>
      </div>
    </main>
  );
}
