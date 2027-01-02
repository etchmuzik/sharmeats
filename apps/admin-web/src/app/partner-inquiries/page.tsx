'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { resolveAdminOnlyAccess } from '@/lib/webState';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import { changeView, checkedPage, QueuePages, usePartnerView } from '@/lib/partnerPages';
import { whatsAppLink } from '@/lib/resultMessages';

interface Inquiry {
  id: string; kind: string; contact_name: string; phone: string; area: string;
  status: 'new' | 'contacted' | 'closed'; created_at: string; same_number: number;
}
const KIND: Record<string, string> = {
  home_cook: 'Home cook', private_chef: 'Private chef',
  hotel_group: 'Hotel with several outlets', grocery: 'Supermarket or grocery', shop: 'Shop', pharmacy: 'Pharmacy', meal_plan: 'Meals for staff',
};
const STATUS = { new: 'Waiting for a call', contacted: 'Contacted', closed: 'Closed' } as const;
const btn = 'inline-flex min-h-[44px] items-center rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';
const when = (at: string) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' }).format(new Date(at));
const starting = (row: Inquiry) => row.kind === 'home_cook' || row.kind === 'private_chef';
const hello = (row: Inquiry) => `أهلاً ${row.contact_name}، معاك شرم إيتس بخصوص طلبك للانضمام. تحب نكلمك إمتى؟${starting(row) ? ' مش محتاج أوراق دلوقتي. قبل أول شغل، هتورينا البطاقة والشهادة الصحية.' : ''}\n\nHello ${row.contact_name}, this is Sharm Eats about your request to join. When can we call you?${starting(row) ? ' No papers now. Before your first job, you show us your ID and a health certificate.' : ''}`;

/** People who left a number for a service that isn't open. Nothing here lists or approves anyone. */
export default function PartnerInquiries() {
  const view = usePartnerView();
  return <Inquiries key={view.key} />;
}

function Inquiries() {
  const router = useRouter();
  const { tab, page } = usePartnerView();
  const closed = tab === 'all';
  const [rows, setRows] = useState<Inquiry[]>([]);
  const [phase, setPhase] = useState<'checking' | 'denied' | 'error' | 'ready'>('checking');
  const [counts, setCounts] = useState({ waiting: 0, total: 0 });
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (!inFlight.current) setPhase('checking');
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
      const redirect = mfaRouteRedirect('/partner-inquiries', 'admin',
        mfaGate(assurance.data?.currentLevel, assurance.data?.nextLevel, { enrollmentRequired: true }));
      if (redirect) { router.replace(redirect); return; }
      const { data, error } = await db.rpc('admin_partner_inquiries_page', { p_include_closed: closed, p_page: page });
      if (error) throw error;
      const { items, total } = checkedPage<Inquiry>(data, page);
      if (!Number.isSafeInteger(data.waiting) || data.waiting < 0 || data.waiting > total) throw new Error('Invalid count');
      setRows(items);
      setCounts({ waiting: data.waiting, total });
      setPhase('ready');
    } catch { setPhase('error'); }
  }, [router, closed, page]);
  useEffect(() => { void refresh(); }, [refresh]);

  async function mark(row: Inquiry, status: 'contacted' | 'closed') {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setFeedback('');
    try {
      const { error } = await createSupabaseBrowserClient().rpc('admin_set_partner_inquiry', { p_id: row.id, p_status: status });
      if (error) throw error;
      setFeedback(`${row.contact_name}: ${STATUS[status].toLowerCase()}.`);
    } catch { setFeedback('The change could not be confirmed. Check the refreshed list before trying again.'); } finally {
      await refresh(); inFlight.current = false; setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-3xl space-y-5 px-5 py-8 text-ink">
      <h1 className="text-3xl font-semibold">Partner inquiries</h1>
      <p className="text-sm text-ink2">Everyone who left a number on the Join page. Nothing here approves anyone or shows to customers. A cook or chef then applies in the app, and you check their papers on Cooks and chefs. Groceries, shops, pharmacies, hotel groups and staff meals aren’t open.</p>
      {feedback && <p role="status">{feedback}</p>}
      {phase === 'checking' && <p role="status">Loading inquiries…</p>}
      {phase === 'denied' && <p>These inquiries require an admin account.</p>}
      {phase === 'error' && <div role="alert">Could not load inquiries. <button onClick={() => void refresh()} className="underline">Try again</button></div>}
      {phase === 'ready' && <>
        <div className="flex flex-wrap gap-3">
          <button className={btn} disabled={busy} onClick={() => void refresh()}>Refresh</button>
          <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" disabled={busy} checked={closed} onChange={e => changeView(e.target.checked ? 'all' : null)} />Show closed ones</label>
        </div>
        <p className="font-semibold">{counts.waiting ? `${counts.waiting} waiting for a call` : 'Nobody is waiting for a call.'}</p>
        <QueuePages total={counts.total} busy={busy} label="Inquiry pages" />
        {rows.map(row => (
          <article key={row.id} aria-label={row.contact_name} className="space-y-2 rounded-xl border border-line bg-surface p-5">
            <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-semibold">{row.contact_name}</h2><span className="text-sm font-semibold">{STATUS[row.status]}</span></div>
            <p>{KIND[row.kind] ?? row.kind} · {row.area.replace(/_/g, ' ')}</p>
            <p><bdi dir="ltr">{row.phone}</bdi></p>
            <p className="text-sm text-ink2">{when(row.created_at)}{row.same_number > 0 && ` · ${row.same_number} more from this number`}</p>
            {row.status !== 'closed' && <div className="flex flex-wrap gap-2 pt-1">
              <a className={btn} href={`tel:${row.phone}`}>Call</a>
              <a className={btn} href={whatsAppLink(row.phone, hello(row))} target="_blank" rel="noopener noreferrer">WhatsApp</a>
              {row.status === 'new' && <button className={btn} disabled={busy} onClick={() => void mark(row, 'contacted')}>Mark contacted</button>}
              <button className={btn} disabled={busy} onClick={() => void mark(row, 'closed')}>Close</button>
            </div>}
          </article>))}
      </>}
    </main>
  );
}
