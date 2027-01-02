'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { resolveAdminOnlyAccess } from '@/lib/webState';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import { whatsAppLink } from '@/lib/resultMessages';
import { changeView, checkedPage, QueuePages, usePartnerView } from '@/lib/partnerPages';
import { joinMessage } from '@/lib/loginLinks';
import { placeDriver, placeShop, reminder, shownClosed, type Board, type Driver, type Shop, type Switch, type Turn } from './board';

const btn = 'inline-flex min-h-[44px] items-center rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';
const SERVICE: Record<string, string> = { food: 'Restaurant', grocery: 'Grocery', pharmacy: 'Pharmacy' };
const GROUPS: [Turn, string][] = [['you', 'Waiting for you'], ['unseen', 'Working, papers not seen'], ['them', 'Waiting for them'], ['ready', 'Ready'], ['off', 'Paused or hidden']];
/** on is the easy side: partners move without the team. */
const SWITCHES: { key: Switch; easy: boolean; name: string; on: string; off: string; sure: string }[] = [
  { key: 'partners_open_themselves', easy: true, name: 'Complete restaurants open by themselves', on: 'New restaurants open without your tap. Anything odd still waits for you.', off: 'Every restaurant waits for your tap.',
    sure: 'Let complete restaurants open without your tap?' },
  { key: 'driver_papers_first', easy: false, name: 'New drivers start before you see their papers', on: 'New drivers can take jobs as soon as they sign up.', off: 'Drivers can’t take jobs until their papers are seen.',
    sure: 'Let new drivers take jobs before anyone has seen their papers?' },
  { key: 'cook_papers_first', easy: false, name: 'Cooks and chefs can be approved before their papers', on: 'You can approve a cook without an ID or health certificate.', off: 'You approve a cook only after seeing both.',
    sure: 'Allow approving cooks and chefs without an ID and a health certificate?' },
];
const REFUSED: Record<string, string> = {
  MFA_REQUIRED: 'Sign in again with your authenticator code first.', KYC_INCOMPLETE: 'Their papers have to be seen first.', NOTE_REQUIRED: 'Write what you saw, in a few words.',
  PARTNER_NOT_FOUND: 'This partner is no longer here. Refresh the page.',
};

/** Everyone who is joining: who waits for the team, who works without papers seen, and the switches. */
export default function Partners() {
  const view = usePartnerView();
  return <BoardView key={view.key} />;
}

function BoardView() {
  const router = useRouter();
  const { id, kind, page } = usePartnerView();
  const [board, setBoard] = useState<Board | null>(null);
  const [phase, setPhase] = useState<'checking' | 'denied' | 'error' | 'ready'>('checking');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [seeing, setSeeing] = useState<string | null>(null);
  const [note, setNote] = useState('');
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
      const redirect = mfaRouteRedirect('/partners', 'admin', mfaGate(assurance.data?.currentLevel, assurance.data?.nextLevel, { enrollmentRequired: true }));
      if (redirect) { router.replace(redirect); return; }
      const { data, error } = await db.rpc('admin_partner_board_page', { p_page: page, p_kind: kind, p_id: id });
      if (error || !data) throw error ?? new Error('No answer');
      const updated = data as Board;
      checkedPage(updated, page);
      if (!updated.counts || Object.values(updated.counts).reduce((sum, n) => sum + n, 0) !== updated.total
        || updated.items.some(item => kind && (item.record.id !== id || item.kind !== kind))) throw new Error('Incomplete list');
      setBoard(updated);
      setPhase('ready');
    } catch { setPhase('error'); }
  }, [router, page, id, kind]);
  useEffect(() => { void refresh(); }, [refresh]);

  async function change(name: string, args: Record<string, unknown>, done: string) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setFeedback('');
    try {
      const { error } = await createSupabaseBrowserClient().rpc(name, args);
      if (error) {
        const known = Object.keys(REFUSED).find(code => error.message?.includes(code));
        setFeedback(known ? REFUSED[known] : 'The change could not be confirmed. Check the refreshed list before trying again.');
      } else { setFeedback(done); setSeeing(null); setNote(''); }
    } catch { setFeedback('The change could not be confirmed. Check the refreshed list before trying again.'); } finally {
      await refresh(); inFlight.current = false; setBusy(false);
    }
  }
  function flip(item: typeof SWITCHES[number], easy: boolean) {
    if (easy && !window.confirm(item.sure)) return;
    void change('admin_set_partner_switch', { p_key: item.key, p_on: easy === item.easy }, `${item.name}: ${easy ? 'on' : 'off'}.`);
  }
  function hide(s: Shop) {
    if (window.confirm(`Hide ${s.name} from customers? It closes now and won’t open by itself again.`)) void change('admin_hide_partner', { p_restaurant_id: s.id }, `${s.name} is hidden.`);
  }
  const driverState = (d: Driver, change_: { verified?: boolean; active?: boolean }, done: string) =>
    void change('admin_set_driver_state', { p_driver_id: d.id, p_verified: change_.verified ?? null, p_active: change_.active ?? null }, done);
  function pause(d: Driver) {
    if (window.confirm(`Pause ${d.name}? They get no new jobs until you switch them on again.`)) driverState(d, { active: false }, `${d.name} is paused.`);
  }

  const papersSeen = (kind: 'driver' | 'restaurant', id: string, name: string) => seeing === id
    ? <form className="flex w-full flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void change('admin_record_papers_seen', { p_kind: kind, p_id: id, p_note: note }, `Papers seen for ${name}.`); }}>
        <label className="min-w-[200px] flex-1 text-sm">What you saw, without ID numbers
          <input autoFocus value={note} maxLength={300} onChange={e => setNote(e.target.value)} className="mt-1 block min-h-[44px] w-full rounded-lg border border-line bg-white px-3" /></label>
        <button type="submit" className={btn} disabled={busy || note.trim().length < 3}>Save</button>
        <button type="button" className={btn} onClick={() => setSeeing(null)}>Cancel</button>
      </form>
    : <button type="button" className={btn} disabled={busy} onClick={() => { setSeeing(id); setNote(''); }}>I saw their papers</button>;

  const contact = (phone: string | null, text: string, label = 'WhatsApp') => phone &&
    <a className={btn} href={whatsAppLink(phone, text)} target="_blank" rel="noopener noreferrer">{label}</a>;

  const card = (id: string, name: string, line: string, says: string, actions: React.ReactNode) => (
    <article key={id} aria-label={name} className="space-y-2 rounded-xl border border-line bg-surface p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-lg font-semibold"><bdi>{name}</bdi></h3><span className="text-sm text-ink2">{line}</span></div>
      <p>{says}</p>
      <div className="flex flex-wrap gap-2 pt-1">{actions}</div>
    </article>);

  const shopCard = (s: Shop) => {
    const place = placeShop(s);
    return card(s.id, s.name, `${SERVICE[s.service] ?? s.service} · ${s.area.replace(/_/g, ' ')}`, place.says, <>
      {s.visible && <button type="button" className={btn} disabled={busy} onClick={() => hide(s)}>Hide</button>}
      {(!s.visible || shownClosed(s)) && place.turn === 'you' && (s.menu_files > 0 && s.missing.includes('dishes')
        ? <Link className={btn} href={`/menu-files/?restaurant=${s.id}`}>Open menu files</Link> : <Link className={btn} href={`/onboarding/?restaurant=${s.id}`}>Open on Onboarding</Link>)}
      {s.service === 'food' && !s.papers_checked && <Link className={btn} href={`/kyc/?restaurant=${s.id}`}>Review documents</Link>}
      {(!s.visible || shownClosed(s)) && s.missing.length > 0 && contact(s.phone, reminder(s), 'Remind on WhatsApp')}
      {!s.papers_checked && !s.papers_seen_at && !s.missing.includes('dishes') && s.service === 'food' && papersSeen('restaurant', s.id, s.name)}
      {s.papers_seen_at && !s.papers_checked && <span className="self-center text-sm text-ink2">Papers seen by hand.</span>}
    </>);
  };
  const driverCard = (d: Driver) => {
    const place = placeDriver(d, board!.switches.driver_papers_first);
    const seen = d.papers_checked || d.papers_seen_at !== null;
    return card(d.id, d.name, `Driver · ${d.vehicle}${d.plate ? ` · ${d.plate}` : ''}`, place.says, <>
      {d.papers_waiting && <Link className={btn} href={`/kyc/?driver=${d.id}`}>Check their papers</Link>}
      {d.active && !d.approved && !d.paper_refused && (seen || !board!.switches.driver_papers_first) &&
        <button type="button" className={btn} disabled={busy} onClick={() => driverState(d, { verified: true, active: true }, `${d.name} can work.`)}>Let them start</button>}
      {!seen && !d.paper_refused && papersSeen('driver', d.id, d.name)}
      {d.active ? <button type="button" className={btn} disabled={busy} onClick={() => pause(d)}>Pause</button>
        : <button type="button" className={btn} disabled={busy} onClick={() => driverState(d, { active: true }, `${d.name} is switched on.`)}>Switch on</button>}
      {contact(d.phone, `أهلاً ${d.name}، معاك شرم إيتس.\n\nHello ${d.name}, this is Sharm Eats.`)}
    </>);
  };

  const elsewhere = board ? ([
    [board.claims_waiting, 'asked to manage a restaurant we already have', '/claims/'],
    [board.cooks_waiting, 'applied as a cook or chef', '/kitchen-providers/'],
    [board.applications_waiting, 'left a driver application', '/riders/'],
    [board.calls_waiting, 'asked for a call', '/partner-inquiries/'],
  ] as [number, string, string][]).filter(([count]) => count > 0) : [];

  return (
    <main className="mx-auto max-w-3xl space-y-6 px-5 py-8 text-ink">
      <h1 className="text-3xl font-semibold">Partners</h1>
      <p className="text-sm text-ink2">Everyone who is joining, and whose turn it is.</p>
      {feedback && <p role="status" className="rounded-lg border border-line bg-surface px-3 py-2">{feedback}</p>}
      {kind && <button className={btn} disabled={busy} onClick={() => changeView(null, 0, true)}>All partners</button>}
      {phase === 'checking' && <p role="status">Loading partners…</p>}
      {phase === 'denied' && <p>Partners require an admin account.</p>}
      {phase === 'error' && <div role="alert">Could not load partners. <button onClick={() => void refresh()} className="underline">Try again</button></div>}
      {phase === 'ready' && board && <>
        <div className="flex flex-wrap gap-2">
          <a className={btn} href={`https://wa.me/?text=${encodeURIComponent(joinMessage(true))}`} target="_blank" rel="noopener noreferrer">Send the sign-up link in Arabic</a>
          <a className={btn} href={`https://wa.me/?text=${encodeURIComponent(joinMessage(false))}`} target="_blank" rel="noopener noreferrer">In English</a>
          <button className={btn} disabled={busy} onClick={() => void refresh()}>Refresh</button>
        </div>
        {elsewhere.length > 0 && <ul className="space-y-1 text-sm">{elsewhere.map(([count, what, href]) =>
          <li key={href}><Link className="underline" href={href}>{count} {count === 1 ? 'person' : 'people'} {what}</Link></li>)}</ul>}
        <QueuePages total={board.total} busy={busy} label="Partner pages" />
        {kind && board.total === 0 && <p>This record is no longer on the partner board.</p>}
        {GROUPS.map(([turn, title]) => {
          const count = board.counts[turn] ?? 0;
          const group = board.items.filter(item => item.turn === turn);
          if (!count && (turn !== 'you' || kind)) return null;
          return <section key={turn} aria-label={title} className="space-y-3">
            <h2 className="text-xl font-semibold">{title} ({count})</h2>
            {count === 0 && <p>Nobody waits for you here.</p>}
            {group.map(item => item.kind === 'restaurant' ? shopCard(item.record) : driverCard(item.record))}
          </section>;
        })}
        {board.unfinished.length > 0 && <section aria-label="Stopped halfway" className="space-y-2"><h2 className="text-xl font-semibold">Stopped halfway</h2>
          <p className="text-sm text-ink2">They confirmed their number, and something went wrong before the login. Trying the page again finishes it.</p>
          <ul className="space-y-2">{board.unfinished.map(row => <li key={row.phone + row.kind} className="flex flex-wrap items-center gap-2"><span><bdi>{row.shop ?? row.name}</bdi> · {row.kind}</span>
            {contact(row.phone, joinMessage(true))}</li>)}</ul></section>}
        <section aria-label="Switches" className="space-y-3"><h2 className="text-xl font-semibold">What happens without you</h2>
          {SWITCHES.map(item => {
            const easy = board.switches[item.key] === item.easy;
            return <div key={item.key} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface p-4">
              <div className="min-w-[220px] flex-1"><p className="font-semibold">{item.name}</p><p className="text-sm text-ink2">{easy ? item.on : item.off}</p></div>
              <button type="button" role="switch" aria-checked={easy} aria-label={item.name} className={btn} disabled={busy} onClick={() => flip(item, !easy)}>{easy ? 'On' : 'Off'}</button></div>;
          })}
        </section>
      </>}
    </main>
  );
}
