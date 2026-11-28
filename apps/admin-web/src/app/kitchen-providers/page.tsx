'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { resolveAdminOnlyAccess } from '@/lib/webState';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';

interface Application {
  id: string;
  name: string;
  area: string;
  bio: string;
  offers_meals: boolean;
  offers_chef: boolean;
  status: 'pending' | 'approved' | 'rejected';
}

export default function KitchenProviders() {
  const router = useRouter();
  const [rows, setRows] = useState<Application[]>([]);
  const [phase, setPhase] = useState<'checking' | 'denied' | 'error' | 'ready'>('checking');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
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
      setPhase('ready');
    } catch {
      setPhase('error');
    }
  }, [router]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function review(application: Application, approve: boolean) {
    if (inFlight.current || !window.confirm(`${approve ? 'Approve' : 'Reject'} the application from ${application.name}?`)) return;
    inFlight.current = true;
    setBusy(true);
    setFeedback('');
    try {
      const { error } = await createSupabaseBrowserClient().rpc('kitchen_admin_review', {
        p_id: application.id, p_approve: approve,
      });
      if (error) throw error;
      setFeedback(`${application.name} — ${approve ? 'approved' : 'rejected'}.`);
    } catch {
      setFeedback('The decision could not be confirmed. Check the refreshed queue before trying again.');
    } finally {
      await refresh();
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl space-y-5 px-5 py-8 text-ink">
      <h1 className="text-3xl font-semibold">Cook and chef applications</h1>
      {feedback && <p role="status">{feedback}</p>}
      {phase === 'checking' && <p role="status">Loading applications…</p>}
      {phase === 'denied' && <p>These applications require an admin account.</p>}
      {phase === 'error' && <div role="alert">Could not load applications. <button onClick={refresh} className="underline">Try again</button></div>}
      {phase === 'ready' && <>
        <button className="rounded border border-line px-4 py-2" disabled={busy} onClick={refresh}>Refresh</button>
        {rows.filter(row => row.status === 'pending').length === 0 && <p>No applications awaiting review.</p>}
        {rows.filter(row => row.status === 'pending').map(row => (
          <article key={row.id} className="space-y-2 rounded-xl border border-line bg-surface p-5">
            <h2 className="text-xl font-semibold">{row.name}</h2>
            <p>{[row.offers_meals && 'Homemade meals', row.offers_chef && 'Private chef'].filter(Boolean).join(' · ')} · {row.area}</p>
            <p className="whitespace-pre-wrap break-words">{row.bio}</p>
            <div className="flex gap-3 pt-2">
              <button className="rounded bg-ink px-4 py-2 text-white" disabled={busy} onClick={() => review(row, true)}>Approve</button>
              <button className="rounded border border-line px-4 py-2" disabled={busy} onClick={() => review(row, false)}>Reject</button>
            </div>
          </article>))}
      </>}
    </main>
  );
}
