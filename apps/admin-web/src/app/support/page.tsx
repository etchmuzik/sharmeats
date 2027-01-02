'use client';

import Link from 'next/link';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { resolveAdminOnlyAccess, realtimeStatusAction, uniqueRealtimeChannelName } from '@/lib/webState';
import { CaseConversation } from './CaseConversation';
import { label, queueKey, waitingFor, type InboxView, type SupportCase } from './caseLabels';

const secondary = 'min-h-10 rounded-lg border border-line bg-white px-3 py-2 text-sm font-semibold';
type Access = { state: 'loading' | 'unauthorized' | 'error' } | { state: 'ready'; id: string; name: string };

export default function SupportInboxPage() {
  const router = useRouter();
  const [access, setAccess] = useState<Access>({ state: 'loading' });
  const [retry, setRetry] = useState(0);
  const { arabic: ar, toggleLanguage } = useOpsLanguage();
  useEffect(() => {
    let active = true;
    const sb = createSupabaseBrowserClient();
    async function check() {
      try {
        const { data, error } = await sb.auth.getSession();
        if (error) throw error;
        if (!active) return;
        if (!data.session) { router.replace('/login'); return; }
        const me = await sb.from('users').select('role,display_name').eq('id', data.session.user.id).single();
        const result = resolveAdminOnlyAccess(me);
        if (active) setAccess(result.state === 'allowed' ? { state: 'ready', id: data.session.user.id, name: result.displayName } : { state: result.state });
      } catch { if (active) setAccess({ state: 'error' }); }
    }
    void check();
    return () => { active = false; };
  }, [retry, router]);
  return <main dir={ar ? 'rtl' : 'ltr'} lang={ar ? 'ar' : 'en'} className="min-h-screen bg-bg text-ink">
    <header className="border-b border-line bg-white px-4 py-4 sm:px-6">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
        <div><h1 className="text-xl font-extrabold">{ar ? 'صندوق الدعم' : 'Support inbox'}</h1>
          {access.state === 'ready' && <span className="text-sm text-ink2">{access.name}</span>}</div>
        <button className={secondary} lang={ar ? 'en' : 'ar'} onClick={toggleLanguage}>{ar ? 'English' : 'العربية'}</button>
      </div>
    </header>
    {access.state === 'ready' ? <CaseInbox actor={access.id} ar={ar} /> :
      <section className="mx-auto max-w-lg space-y-3 p-6">
        <p role="status">{access.state === 'loading' ? (ar ? 'جارٍ التحقق من حسابك…' : 'Checking your account…') :
          access.state === 'unauthorized' ? (ar ? 'صندوق الدعم متاح لحسابات الإدارة فقط.' : 'An admin account is required to open support.') :
          (ar ? 'تعذّر التحقق من حسابك.' : 'Your account could not be verified.')}</p>
        {access.state === 'error' && <button className={secondary} onClick={() => { setAccess({ state: 'loading' }); setRetry(n => n + 1); }}>{ar ? 'إعادة المحاولة' : 'Retry'}</button>}
        {access.state !== 'loading' && <>
          <Link href="/" className={secondary}>{ar ? 'لوحة التوزيع' : 'Dispatch board'}</Link>{' '}
          <button className={secondary} onClick={async () => { await createSupabaseBrowserClient().auth.signOut(); router.replace('/login'); }}>{ar ? 'تسجيل الخروج' : 'Sign out'}</button>
        </>}
      </section>}
  </main>;
}

function CaseInbox({ actor, ar }: { actor: string; ar: boolean }) {
  const [view, setView] = useState<InboxView>('waiting');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [held, setHeld] = useState<SupportCase | null>(null);
  const [snapshot, setSnapshot] = useState<{ view: InboxView; page: number; rows: SupportCase[] } | null>(null);
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  const [realtime, setRealtime] = useState(false);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    const task = new URLSearchParams(location.search).get('task');
    if (!task || !/^[a-f0-9-]{36}$/i.test(task)) return;
    let active = true;
    void (async () => {
      try {
        const { data, error } = await createSupabaseBrowserClient().rpc('ops_waiting_position', { p_task: task })
          .abortSignal(AbortSignal.timeout(12000));
        if (!active) return;
        if (error || !Number.isInteger(data?.page) || !data?.subject) throw new Error('Unavailable');
        setPage(data.page); setSelected(data.subject);
      } catch { if (active) setMissing(true); }
    })();
    return () => { active = false; };
  }, []);
  const [connection, setConnection] = useState(0);
  useEffect(() => {
    const sb = createSupabaseBrowserClient();
    let active = true;
    const refresh = () => { if (active && document.visibilityState !== 'hidden') setRevision(n => n + 1); };
    const ch = sb.channel(uniqueRealtimeChannelName('admin:support'))
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'support_messages' }, refresh)
      .subscribe(status => {
        if (!active) return;
        const state = realtimeStatusAction(status);
        if (state === 'resync') { setRealtime(true); refresh(); }
        if (state === 'closed' || state === 'reconnecting') setRealtime(false);
      });
    const timer = setInterval(refresh, 20_000);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false; clearInterval(timer); void sb.removeChannel(ch);
      window.removeEventListener('online', refresh); document.removeEventListener('visibilitychange', refresh);
    };
  }, [connection]);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const { data, error } = view === 'waiting'
          ? await createSupabaseBrowserClient().rpc('support_waiting_queue', { p_offset: page * 25 })
          : await createSupabaseBrowserClient().rpc('support_operator_queue', { p_view: view, p_offset: page * 25 });
        if (error) throw error;
        if (!active) return;
        const rows = (data ?? []) as SupportCase[];
        setSnapshot({ view, page, rows }); setFailed(false);
        setHeld(open => rows.find(item => open && queueKey(item) === queueKey(open)) ?? open);
      } catch { if (active) setFailed(true); }
    }
    void load();
    return () => { active = false; };
  }, [view, page, revision]);
  const current = snapshot?.view === view && snapshot.page === page ? snapshot.rows : null;
  const listed = current?.slice(0,25).find(item => queueKey(item) === selected);
  // An answered chat leaves the waiting list. Keep it open so the admin can read
  // their reply and finish the case instead of losing the page under them.
  const row = listed ?? (view === 'waiting' && current && held && queueKey(held) === selected
    ? { ...held, waiting_since: undefined, reply_due_at: undefined } : undefined);
  function changePage(next: number) { setSelected(null); setFailed(false); setPage(next); }
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  return <div className="mx-auto max-w-6xl space-y-4 px-4 py-5 sm:px-6">
    <nav aria-label={ar ? 'نوع المحادثة' : 'Inbox views'} className="flex flex-wrap gap-2">
      {(['waiting','active','general','closed'] as const).map(v => <button key={v} aria-pressed={view === v}
        className={view === v ? 'min-h-10 rounded-lg bg-ink px-3 py-2 text-sm font-bold text-white' : secondary}
        onClick={() => { setView(v); changePage(0); }}>{label(v === 'closed' ? 'archive' : v, ar)}</button>)}
    </nav>
    {(failed || !realtime) && <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-line bg-white px-3 py-2 text-sm text-ink2">
      <span>{failed ? (ar ? 'تعذّر تحديث القائمة. قد تكون المعلومات المعروضة قديمة.' : 'The inbox could not refresh. Displayed information may be out of date.') :
        (ar ? 'يتم التحديث تلقائيًا كل ٢٠ ثانية أثناء الاتصال بالتحديثات المباشرة.' : 'Refreshing every 20 seconds while live updates reconnect.')}</span>
      <button className={secondary} onClick={() => { refresh(); if (!realtime) setConnection(n => n + 1); }}>{ar ? 'تحديث' : 'Refresh'}</button>
    </div>}
    <div className="grid gap-4 md:grid-cols-[minmax(230px,1fr)_2fr]">
      <aside className="min-w-0 space-y-2">
        {current === null ? <p role="status">{failed ? (ar ? 'القائمة غير متاحة.' : 'Inbox unavailable.') : (ar ? 'جارٍ التحميل…' : 'Loading…')}</p> :
          current.length === 0 ? <p className="rounded-xl border border-dashed border-line bg-white p-5">{view === 'waiting'
            ? (ar ? 'لا أحد بانتظار رد.' : 'Nobody is waiting for a reply.') : (ar ? 'لا توجد محادثات هنا.' : 'No conversations here.')}</p> :
          current.slice(0,25).map(item => <button key={queueKey(item)} aria-pressed={selected === queueKey(item)}
            className={'w-full rounded-xl border bg-white p-3 text-start ' + (selected === queueKey(item) ? 'border-accent' : 'border-line')}
            onClick={() => { setSelected(queueKey(item)); setHeld(item); }}>
            <span className="flex flex-wrap items-center justify-between gap-1"><strong>{label(item.reason_code,ar) || item.customer_name || (ar ? 'عميل' : 'Customer')}</strong>
              {item.priority && <span className={'rounded-lg px-2 py-1 text-xs font-bold ' + (item.priority === 'urgent' ? 'bg-redsoft text-red' : 'bg-sand text-ink2')}>{label(item.priority,ar)}</span>}</span>
            <span className="mt-1 flex flex-wrap gap-2 text-sm text-ink2">{item.case_id && <span>{item.customer_name}</span>}{item.order_code && <bdi>#{item.order_code}</bdi>}
              {item.unread > 0 && <span className="font-bold text-ink">{item.unread} {ar ? 'غير مقروءة' : 'unread'}</span>}</span>
            {item.waiting_since && <span className="mt-1 block text-sm font-semibold">
              {ar ? 'ينتظر منذ' : 'Waiting'} {waitingFor(item.waiting_since, ar)}
              {item.reply_due_at && Date.parse(item.reply_due_at) < Date.now() && <strong className="ms-2 text-red">{ar ? 'متأخر' : 'Overdue'}</strong>}</span>}
            <span dir="auto" className="block truncate text-sm text-ink2">{item.last_body}</span>
          </button>)}
        {(page > 0 || (current?.length ?? 0)>25) && <div className="flex gap-2">
          <button className={secondary} disabled={!page} onClick={() => changePage(page - 1)}>{ar ? 'السابق' : 'Previous'}</button>
          <button className={secondary} disabled={(current?.length ?? 0)<=25} onClick={() => changePage(page + 1)}>{ar ? 'التالي' : 'Next'}</button></div>}
      </aside>
      <section className="min-w-0 rounded-2xl border border-line bg-white p-4">
        {(missing || (view==='waiting' && current && selected && !row)) && <p role="status">
          {ar ? 'تعذّر العثور على المحادثة في قائمة الانتظار.' : 'Could not locate this conversation in the waiting queue.'}
        </p>}
        {row?.waiting_since && <button className={secondary} onClick={()=>window.dispatchEvent(new CustomEvent('sharmeats:handover', {
          detail:{ kind:'support', id:queueKey(row), title:ar ? 'محادثة دعم' : 'Support conversation' },
        }))}>{ar ? 'تسليم للوردية' : 'Hand over'}</button>}
        {row ? <CaseConversation key={queueKey(row)} row={row} actor={actor} ar={ar} revision={revision}
          refresh={refresh} onResolved={() => { setView('closed'); setPage(0); refresh(); }} /> :
          <p className="py-12 text-center text-ink2">{ar ? 'اختر محادثة لعرض تفاصيلها.' : 'Select a conversation to see its details.'}</p>}
      </section>
    </div>
  </div>;
}
