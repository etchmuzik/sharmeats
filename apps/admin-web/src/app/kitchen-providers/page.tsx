'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { resolveAdminOnlyAccess } from '@/lib/webState';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import { ResultMessageBar, type ReadyResult } from '../ResultMessageBar';
import { SERVICE_NAME, ServiceReview, type CookService, type ServiceChecks } from './ServiceReview';

interface Application {
  id: string;
  name: string;
  area: string;
  bio: string;
  status: 'pending' | 'approved';
  phone: string | null;
  blocked: boolean;
  services: CookService[];
}
/** Why the database said no, in words the admin can act on. */
const REFUSED: Record<string, string> = {
  SERVICE_CHECKS_REQUIRED: 'Every check has to be ticked first. Refresh this page if you cannot see them.',
  HEALTH_CERTIFICATE_EXPIRED: 'The certificate date has to be in the future.',
  NO_OPEN_APPLICATION: 'This application was sent back or the account is blocked, so it cannot be approved now.',
  SERVICE_NOT_REQUESTED: 'They no longer ask for this service.',
  SERVICE_NOT_LIVE: 'This service was already paused.',
  NO_PENDING_APPLICATION: 'This application was already decided.',
};

export default function KitchenProviders() {
  const router = useRouter();
  const [rows, setRows] = useState<Application[]>([]);
  const [phase, setPhase] = useState<'checking' | 'denied' | 'error' | 'ready'>('checking');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [papersLater, setPapersLater] = useState(false);
  const [result, setResult] = useState<ReadyResult | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    setPhase('checking');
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
      const redirect = mfaRouteRedirect('/kitchen-providers', 'admin', gate);
      if (redirect) { router.replace(redirect); return; }
      const { data, error } = await db.rpc('kitchen_admin_applications');
      if (error) throw error;
      setRows((data ?? []) as Application[]);
      // Without a clear answer the papers come first.
      const rules = await db.rpc('partner_rules');
      setPapersLater(!rules.error && (rules.data as { cook_papers_first?: unknown } | null)?.cook_papers_first === false);
      setPhase('ready');
    } catch {
      setPhase('error');
    }
  }, [router]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function decide(question: string, name: string, args: Record<string, unknown>, done: string, ready: ReadyResult) {
    if (inFlight.current || !window.confirm(question)) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback('');
    setResult(null);
    try {
      const { error } = await createSupabaseBrowserClient().rpc(name, args);
      if (error) {
        setFeedback(REFUSED[Object.keys(REFUSED).find(key => error.message?.startsWith(key)) ?? '']
          ?? 'The decision could not be confirmed. Check the refreshed list before trying again.');
      } else {
        setFeedback(done);
        setResult(ready);
      }
    } catch {
      setFeedback('The decision could not be confirmed. Check the refreshed list before trying again.');
    } finally {
      await refresh();
      inFlight.current = false;
      setBusy(false);
    }
  }
  const approve = (row: Application, { service }: CookService, checks: ServiceChecks) => decide(
    `Approve ${SERVICE_NAME[service].toLowerCase()} for ${row.name}? Customers can book it once they add what they offer.`,
    'kitchen_admin_approve_service', { p_id: row.id, p_service: service, p_checks: checks },
    `${row.name}: ${SERVICE_NAME[service].toLowerCase()} approved.`,
    { who: row.name, phone: row.phone, message: { kind: 'cook_live', service } });
  const pause = (row: Application, { service, upcoming }: CookService, reason: string) => decide(
    `Pause ${SERVICE_NAME[service].toLowerCase()} for ${row.name}? Nobody can book it until you approve it again.${upcoming ? ` ${upcoming} agreed ${upcoming === 1 ? 'booking stays' : 'bookings stay'} as they are.` : ''}`,
    'kitchen_admin_pause_service', { p_id: row.id, p_service: service, p_reason: reason },
    `${row.name}: ${SERVICE_NAME[service].toLowerCase()} paused.`,
    { who: row.name, phone: row.phone, message: { kind: 'cook_paused', service, reason } });
  const sendBack = (row: Application, reason: string) => decide(
    `Send the application back to ${row.name}? They can correct it and send it again.`,
    'kitchen_admin_review', { p_id: row.id, p_approve: false }, `${row.name}: sent back to correct.`,
    { who: row.name, phone: row.phone, message: { kind: 'cook_sent_back', reason } });

  const list = (title: string, status: Application['status'], none: string) => {
    const shown = rows.filter(row => row.status === status);
    return <section className="space-y-3" aria-label={title}>
      <h2 className="text-xl font-semibold">{title}</h2>
      {shown.length === 0 && <p>{none}</p>}
      {shown.map(row => (
        <article key={row.id} aria-label={row.name} className="space-y-3 rounded-xl border border-line bg-surface p-5">
          <h3 className="text-lg font-semibold">{row.name}</h3>
          <p>{row.area}{row.phone && <> · <bdi dir="ltr">{row.phone}</bdi></>}</p>
          <p className="whitespace-pre-wrap break-words">{row.bio}</p>
          {row.blocked && <p className="font-semibold text-red-700">This account is blocked, so customers do not see it.</p>}
          {status === 'pending' && <p className="text-sm text-ink2">Customers will see the name, area and text above. Send it back if any of them holds a home address or a phone number.</p>}
          {(row.services ?? []).map(item => <ServiceReview key={`${item.service}-${item.state}-${item.health_valid_until}`} who={row.name} item={item} disabled={busy} papersLater={papersLater}
            onApprove={checks => void approve(row, item, checks)} onPause={reason => void pause(row, item, reason)} />)}
          {status === 'pending' && <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[200px] flex-1 text-sm">What should they correct?
              <input value={reasons[row.id] ?? ''} maxLength={300} disabled={busy} onChange={e => setReasons(all => ({ ...all, [row.id]: e.target.value }))}
                className="mt-1 block min-h-[44px] w-full rounded-lg border border-line bg-white px-3" /></label>
            <button type="button" className="rounded-lg border border-line px-4 py-2 font-semibold disabled:opacity-50"
              disabled={busy || (reasons[row.id] ?? '').trim().length < 6} onClick={() => void sendBack(row, reasons[row.id].trim())}>Send back</button>
          </div>}
        </article>))}
    </section>;
  };

  return (
    <main className="mx-auto max-w-3xl space-y-5 px-5 py-8 text-ink">
      <h1 className="text-3xl font-semibold">Cook and chef applications</h1>
      {feedback && <p role="status">{feedback}</p>}
      {result && <ResultMessageBar result={result} onClose={() => setResult(null)} />}
      {phase === 'checking' && <p role="status">Loading applications…</p>}
      {phase === 'denied' && <p>These applications require an admin account.</p>}
      {phase === 'error' && <div role="alert">Could not load applications. <button onClick={refresh} className="underline">Try again</button></div>}
      {phase === 'ready' && <>
        <button className="rounded border border-line px-4 py-2" disabled={busy} onClick={refresh}>Refresh</button>
        <p className="text-sm text-ink2">Look at the papers in person or on a call. Do not ask for photos of them on WhatsApp.</p>
        {list('Waiting for you', 'pending', 'No applications awaiting review.')}
        {list('Approved cooks and chefs', 'approved', 'Nobody is approved yet.')}
      </>}
    </main>
  );
}
