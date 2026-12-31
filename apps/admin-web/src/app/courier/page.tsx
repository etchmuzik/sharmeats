'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  courierErrors, courierStatus, courierSteps, payBack, serviceState, stepsFor, wholeAmount,
  type CourierBoard, type CourierJob, type CourierPlace, type CourierRider, type CourierService, type CourierStep,
} from '@/lib/courier';
import { safeDisplayError } from '@/lib/displayError';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { resolveAdminOnlyAccess } from '@/lib/webState';

const button = 'rounded border border-line px-3 py-2 disabled:opacity-50';
const input = 'w-full rounded border border-line bg-surface px-3 py-2';
const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' });
type Act = (name: string, params: Record<string, unknown>, done: string) => Promise<void>;

export default function CourierPage() {
  const router = useRouter();
  const [board, setBoard] = useState<CourierBoard | null>(null);
  const [phase, setPhase] = useState<'checking' | 'denied' | 'error' | 'ready'>('checking');
  const [problem, setProblem] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const db = createSupabaseBrowserClient();
      const { data: { session }, error: authError } = await db.auth.getSession();
      if (authError) throw authError;
      if (!session) { router.replace('/login'); return; }
      const [profile, assurance] = await Promise.all([
        db.from('users').select('role, display_name').eq('id', session.user.id).single(),
        db.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      const access = resolveAdminOnlyAccess(profile);
      if (access.state === 'error' || assurance.error) throw new Error('Cannot verify access');
      if (access.state !== 'allowed') { setPhase('denied'); return; }
      const gate = mfaGate(assurance.data?.currentLevel, assurance.data?.nextLevel, { enrollmentRequired: true });
      const redirect = mfaRouteRedirect('/courier', 'admin', gate);
      if (redirect) { router.replace(redirect); return; }
      const { data, error } = await db.rpc('admin_courier_board');
      if (error) throw error;
      setBoard(data as unknown as CourierBoard);
      setPhase('ready');
    } catch (error) {
      setProblem(safeDisplayError(error, { fallback: 'Could not load parcels.', known: courierErrors }));
      setPhase('error');
    }
  }, [router]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden && !inFlight.current) void refresh(); }, 20_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const act: Act = async (name, params, done) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback('');
    try {
      const { error } = await createSupabaseBrowserClient().rpc(name, params);
      if (error) throw error;
      setFeedback(done);
    } catch (error) {
      setFeedback(safeDisplayError(error, { fallback: 'That could not be confirmed. Check the parcel before trying again.', known: courierErrors }));
    } finally {
      await refresh();
      inFlight.current = false;
      setBusy(false);
    }
  };

  const open = board?.jobs.filter(job => !job.closed) ?? [];
  const closed = board?.jobs.filter(job => job.closed) ?? [];
  return (
    <main className="mx-auto max-w-4xl space-y-6 px-5 py-8 text-ink">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold">Parcels</h1>
        {phase === 'ready' && <button type="button" className={button} disabled={busy} onClick={() => void refresh()}>Refresh</button>}
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {phase === 'checking' && <p role="status">Loading parcels…</p>}
      {phase === 'denied' && <p>Parcels require an admin account.</p>}
      {phase === 'error' && <div role="alert">{problem} <button type="button" onClick={() => void refresh()} className="underline">Try again</button></div>}
      {phase === 'ready' && board && <>
        <p className="rounded-xl border border-line bg-surface p-4 font-semibold">{serviceState(board.service)}</p>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">In progress ({open.length})</h2>
          {open.length === 0 && <p>No parcels in progress.</p>}
          {open.map(job => <ParcelCard key={job.id} job={job} riders={board.riders} busy={busy} act={act} />)}
        </section>
        {board.service && <Riders riders={board.riders} area={board.service.area_id} busy={busy} act={act} />}
        {board.service && <Prices key={JSON.stringify(board.service)} service={board.service} busy={busy} act={act} />}
        {closed.length > 0 && <section className="space-y-3">
          <h2 className="text-xl font-semibold">Finished</h2>
          {closed.map(job => <ParcelCard key={job.id} job={job} riders={[]} busy={busy} act={act} />)}
        </section>}
      </>}
    </main>
  );
}

function Place({ title, place }: { title: string; place: CourierPlace | null }) {
  return <div>
    <dt className="text-sm text-ink2">{title}</dt>
    <dd className="break-words">
      {place?.name ? <>{place.name} · <bdi>{place.phone}</bdi><br />{place.address}{place.notes && <><br />{place.notes}</>}</> : 'Removed after 90 days'}
      {place?.lat != null && place.lng != null && <><br /><a className="underline" target="_blank" rel="noreferrer"
        href={`https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lng}`}>Open map</a></>}
    </dd>
  </div>;
}

function ParcelCard({ job, riders, busy, act }: { job: CourierJob; riders: CourierRider[]; busy: boolean; act: Act }) {
  const [rider, setRider] = useState('');
  const [step, setStep] = useState<CourierStep | null>(null);
  const [reason, setReason] = useState('');
  const available = riders.filter(r => r.allowed && r.free);
  return <article className="space-y-3 rounded-xl border border-line bg-surface p-5">
    <div className="flex flex-wrap justify-between gap-2">
      <h3 className="text-lg font-semibold">{job.reference} · {courierStatus(job.status)}</h3>
      <span>{time.format(new Date(job.created_at))}</span>
    </div>
    <p>{[job.category.replaceAll('_', ' '), job.band, job.fragile && 'fragile', `worth EGP ${job.value_egp}`].filter(Boolean).join(' · ')}</p>
    <p>Price EGP {job.fee_egp} ({job.cash_paid ? 'cash collected' : 'not paid yet'}) · rider earns EGP {job.earn_egp}{job.rider && ` · ${job.rider}`}</p>
    {payBack(job) && <p className="font-semibold">{payBack(job)}</p>}
    <dl className="grid gap-3 sm:grid-cols-2"><Place title="From" place={job.pickup} /><Place title="To" place={job.dropoff} /></dl>
    {job.status === 'requested' && <div className="flex flex-wrap gap-2">
      <select aria-label={`Rider for ${job.reference}`} className={`${input} max-w-xs`} value={rider} onChange={e => setRider(e.target.value)}>
        <option value="">{available.length ? 'Choose a rider' : 'No allowed rider is free'}</option>
        {available.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
      <button type="button" className="rounded bg-ink px-4 py-2 text-white disabled:opacity-50" disabled={busy || !rider}
        onClick={() => void act('admin_offer_courier', { p_job_id: job.id, p_driver_id: rider, p_request_id: crypto.randomUUID() }, `${job.reference} offered.`)}>
        Offer to rider
      </button>
    </div>}
    <div className="flex flex-wrap gap-2">
      {stepsFor(job.status, job.paid_back).map(name => <button type="button" key={name} className={button} disabled={busy} aria-pressed={step === name}
        onClick={() => setStep(step === name ? null : name)}>{courierSteps[name]}</button>)}
    </div>
    {step && stepsFor(job.status, job.paid_back).includes(step) && <form className="flex flex-wrap gap-2" onSubmit={e => {
      e.preventDefault();
      void act('admin_courier_step', { p_job_id: job.id, p_expected_version: job.version, p_step: step, p_reason: reason.trim() },
        `${job.reference}: ${courierSteps[step].toLowerCase()}.`).then(() => { setStep(null); setReason(''); });
    }}>
      <input aria-label="Reason" placeholder="Why? (kept with the parcel)" className={`${input} max-w-md`} required minLength={3} maxLength={60}
        value={reason} onChange={e => setReason(e.target.value)} />
      <button type="submit" className="rounded bg-ink px-4 py-2 text-white disabled:opacity-50" disabled={busy || reason.trim().length < 3}>{courierSteps[step]}</button>
    </form>}
    {!!job.events?.length && <details><summary className="cursor-pointer">History</summary>
      <ol className="mt-2 space-y-1 text-sm">{job.events.map((event, i) => <li key={i}>
        {time.format(new Date(event.at))} · {courierStatus(event.status)} · {event.by}{event.reason && ` · ${event.reason}`}
      </li>)}</ol>
    </details>}
  </article>;
}

function Riders({ riders, area, busy, act }: { riders: CourierRider[]; area: string; busy: boolean; act: Act }) {
  return <section className="space-y-3">
    <h2 className="text-xl font-semibold">Riders who carry parcels</h2>
    <p>Allow a rider only when their app has the parcel screen. A rider holds one job at a time, food or parcel.</p>
    {riders.length === 0 && <p>No approved riders yet.</p>}
    <ul className="space-y-2">{riders.map(rider => <li key={rider.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface p-3">
      <span>{rider.name} · {rider.status.replace('_', ' ')}{rider.allowed && ' · carries parcels'}</span>
      <button type="button" className={button} disabled={busy} onClick={() => void act(
        rider.allowed ? 'revoke_delivery_pilot_access' : 'grant_delivery_pilot_access',
        { p_subject_kind: 'driver', p_subject_id: rider.id, p_service_area_id: area, p_reason: 'Set on the Parcels page' },
        `${rider.name}: ${rider.allowed ? 'no longer carries parcels' : 'can carry parcels'}.`)}>
        {rider.allowed ? 'Stop parcels' : 'Allow parcels'}
      </button>
    </li>)}</ul>
  </section>;
}

const priceFields = [
  ['base_fee_egp', 'p_base', 'Customer: base price (EGP)'], ['included_distance_m', 'p_included_m', 'Metres included in the base price'],
  ['per_started_km_egp', 'p_per_km', 'Customer: each km after that (EGP)'], ['min_fee_egp', 'p_min', 'Lowest price (EGP)'],
  ['max_fee_egp', 'p_max', 'Highest price (EGP)'], ['driver_base_earning_egp', 'p_driver_base', 'Rider: base pay (EGP)'],
  ['driver_per_started_km_egp', 'p_driver_per_km', 'Rider: each km after that (EGP)'],
] as const;

function Prices({ service, busy, act }: { service: CourierService; busy: boolean; act: Act }) {
  const [values, setValues] = useState(() => Object.fromEntries(priceFields.map(([key]) => [key, String(service[key] ?? '')])));
  const [auto, setAuto] = useState(service.auto_offer);
  const [reason, setReason] = useState('');
  const amounts = priceFields.map(([key, param]) => [param, wholeAmount(values[key])] as const);
  const valid = amounts.every(([, amount]) => amount !== null) && reason.trim().length >= 3;
  return <section className="space-y-3">
    <h2 className="text-xl font-semibold">Prices</h2>
    <p>Parcels already booked keep their price.</p>
    <form className="grid gap-3 rounded-xl border border-line bg-surface p-5 sm:grid-cols-2" onSubmit={e => {
      e.preventDefault();
      if (valid) void act('admin_set_courier_prices', { p_area_id: service.area_id, ...Object.fromEntries(amounts), p_auto_offer: auto, p_reason: reason.trim() }, 'Prices saved.');
    }}>
      {priceFields.map(([key, , label]) => <label key={key} className="space-y-1"><span>{label}</span>
        <input className={input} inputMode="numeric" value={values[key]} onChange={e => setValues({ ...values, [key]: e.target.value })} /></label>)}
      <label className="flex items-center gap-2"><input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} />
        <span>Offer each parcel to the nearest allowed rider automatically</span></label>
      <label className="space-y-1 sm:col-span-2"><span>Reason for the change</span>
        <input className={input} maxLength={200} value={reason} onChange={e => setReason(e.target.value)} /></label>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" className="rounded bg-ink px-4 py-2 text-white disabled:opacity-50" disabled={busy || !valid}>Save prices</button>
        {service.intake === 'open' && <button type="button" className={button} disabled={busy}
          onClick={() => { if (window.confirm('Stop new parcels now? Parcels in progress continue.')) void act('set_delivery_service_config', { p_service_area_id: service.area_id, p_intake_state: 'closed', p_reason: 'Paused on the Parcels page' }, 'New parcels are stopped.'); }}>
          Stop new parcels</button>}
      </div>
    </form>
  </section>;
}
