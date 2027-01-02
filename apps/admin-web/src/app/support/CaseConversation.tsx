'use client';

import { useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { hasErrorMarker } from '@/lib/displayError';
import { label, queueKey, resolutions, type SupportCase } from './caseLabels';

type Message = { id: string; body: string; from_support: boolean; automatic: boolean; read_at: string | null; created_at: string };
const button = 'min-h-10 rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';
const primary = 'min-h-10 rounded-lg bg-ink px-4 py-2 text-sm font-bold text-white disabled:opacity-50';
const field = 'w-full rounded-lg border border-line bg-white px-3 py-2 text-sm';

export function CaseConversation({ row, ar, actor, revision, refresh, onResolved }: {
  row: SupportCase; ar: boolean; actor: string; revision: number; refresh: () => void; onResolved: () => void;
}) {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [historyPage, setHistoryPage] = useState(0);
  const [more, setMore] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState('');
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const [reviewed, setReviewed] = useState<string | null | undefined>();
  const [earlierCustomer, setEarlierCustomer] = useState<Message | null>(null);
  const [transfer, setTransfer] = useState<string | null>(null);
  const lock = useRef(false);
  const sb = createSupabaseBrowserClient();
  const { case_id: caseId, customer_id: customerId } = row;
  const mine = row.owner_id === actor;
  const closed = row.status === 'resolved' || row.status === 'closed';
  const canReply = !closed && (!caseId || mine);
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const q = sb.from('support_messages').select('id,body,from_support,automatic,read_at,created_at').eq('user_id',customerId);
        const scoped = caseId ? q.eq('case_id',caseId) : q.is('case_id',null);
        const result = await scoped.order('created_at',{ ascending: false }).order('id',{ ascending: false }).range(historyPage*100,historyPage*100+100);
        if (result.error) throw result.error;
        if (!active) return;
        const data = (result.data ?? []) as Message[];
        const visible = data.slice(0,100).reverse();
        // A long run of staff replies can put the last customer message off page one.
        // Display that message too before allowing a resolution.
        let earlier: Message | null = null;
        if (!historyPage && caseId && data.length > 100 && !visible.some(m => !m.from_support)) {
          const latest = await sb.from('support_messages').select('id,body,from_support,automatic,read_at,created_at')
            .eq('user_id',customerId).eq('case_id',caseId).eq('from_support',false)
            .order('created_at',{ ascending: false }).order('id',{ ascending: false }).limit(1).maybeSingle();
          if (latest.error) throw latest.error;
          if (!active) return;
          earlier = latest.data as Message | null;
        }
        setEarlierCustomer(earlier);
        setMessages(visible); setMore(data.length>100); setHistoryError(false);
        const ids = visible.filter(m => !m.from_support && !m.read_at).map(m => m.id);
        if (ids.length) {
          const marked = await sb.rpc('mark_support_inbox_read', { p_customer_id: customerId, p_case_id: caseId, p_message_ids: ids });
          if (marked.error) throw marked.error;
          if (active) refresh();
        }
      } catch { if (active) setHistoryError(true); }
    }
    void load();
    return () => { active = false; };
  }, [caseId, customerId, historyPage, refresh, revision, sb]);

  const run = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try { await action(); }
    catch (err) {
      if (hasErrorMarker(err,'NEW_MESSAGE')) {
        setHistoryPage(0);
        setMessages(null);
        setEarlierCustomer(null);
      }
      setError(err);
    }
    finally { lock.current = false; setBusy(false); refresh(); }
  };
  async function rpc(name: string, args: Record<string, unknown>) {
    const result = await sb.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  }
  const reply = () => run(async () => {
    const body = draft.trim();
    if (!canReply || !body) return;
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([actor,queueKey(row),body])));
    const storageKey = 'support-reply:' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2,'0')).join('');
    const request = sessionStorage.getItem(storageKey) ?? crypto.randomUUID();
    sessionStorage.setItem(storageKey,request);
    await rpc('reply_to_support_inbox', { p_customer_id: customerId, p_case_id: caseId, p_message: body, p_request_id: request });
    setDraft(''); setHistoryPage(0); sessionStorage.removeItem(storageKey);
  });
  // The newest customer message on screen; the server refuses if a newer one has arrived.
  const latestCustomer = historyPage === 0 ? messages?.findLast(m => !m.from_support) ?? earlierCustomer : null;
  const seenThrough = latestCustomer?.created_at;
  const seenId = latestCustomer?.id ?? null;
  const currentHistory = historyPage === 0 && messages !== null && !historyError;
  const needsReview = hasErrorMarker(error,'NEW_MESSAGE') || (reviewed !== undefined && reviewed !== seenId);
  const showReview = currentHistory && needsReview && !!caseId && mine && !closed;
  const canDismiss = currentHistory && !!row.waiting_since && !!seenThrough && (!caseId || !!row.first_responded_at);
  const noReplyNeeded = () => run(async () => {
    const cleared = await rpc('support_no_reply_needed', { p_customer_id: customerId, p_case_id: caseId, p_seen_through: seenThrough });
    if (!cleared) throw new Error('NEW_MESSAGE');
  });
  const resolve = () => run(async () => {
    if (!caseId || !mine || closed || !currentHistory || needsReview || !code) return;
    await rpc('resolve_support_case', {
      p_case_id: caseId, p_resolution_code: code, p_seen_message_id: seenId, p_note: note.trim() || null,
    });
    onResolved();
  });
  const date = (v: string) => new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' }).format(new Date(v));
  function deadline(value: string | null, done: boolean) {
    if (!value) return '—';
    return <><time dateTime={value}>{date(value)}</time>{!done && Date.parse(value)<Date.now() && <strong className="ms-1 text-red">{ar ? 'متأخر' : 'Overdue'}</strong>}</>;
  }
  const actionError = hasErrorMarker(error,'NEW_MESSAGE') ? (ar ? 'وصلت رسالة جديدة من العميل. اقرأها أولًا.' : 'The customer has just written again. Read the new message first.') :
    hasErrorMarker(error,'CASE_OWNED') ? (ar ? 'تغيّر المسؤول عن البلاغ. راجع المسؤول قبل إعادة المحاولة.' : 'Case ownership changed. Check the current owner before retrying.') :
    hasErrorMarker(error,'CASE_UNAVAILABLE') ? (ar ? 'لم يعد هذا البلاغ متاحًا لهذا الإجراء.' : 'This case is no longer available for this action.') :
    (ar ? 'تعذّر تأكيد الإجراء. تحقّق من اتصالك وحاول مرة أخرى.' : 'The action could not be confirmed. Check your connection and try again.');
  return <div className="space-y-4">
    <header>
      <h2 className="text-lg font-bold">{label(row.reason_code,ar) || label('general',ar)} {row.order_code && <a className="underline" href={`/#find=${encodeURIComponent(row.order_code)}`} target="_blank" rel="noreferrer"
        title={ar ? 'البحث في الطلبات النشطة' : 'Find in active dispatch'}><bdi>#{row.order_code}</bdi></a>}</h2>
      <p className="text-sm text-ink2">{row.customer_name || (ar ? 'العميل' : 'Customer')} {caseId && ' · ' + label(row.status,ar)}</p>
    </header>
    {caseId && <div className="space-y-3 rounded-xl border border-line bg-bg p-3">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div><dt className="text-ink2">{ar ? 'الأولوية' : 'Priority'}</dt><dd className="font-bold">{label(row.priority,ar)}</dd></div>
        <div><dt className="text-ink2">{ar ? 'المسؤول' : 'Owner'}</dt><dd>{mine ? (ar ? 'أنت' : 'You') : row.owner_name || (row.owner_id ? (ar ? 'زميل' : 'Another operator') : (ar ? 'غير مُعيّن' : 'Unassigned'))}</dd></div>
        <div><dt className="text-ink2">{ar ? 'موعد أول رد (القاهرة)' : 'First response due (Cairo)'}</dt><dd>{deadline(row.response_due_at,!!row.first_responded_at || closed)}</dd>
          {row.first_responded_at && <dd>{ar ? 'تم الرد' : 'Replied'} · {date(row.first_responded_at)}</dd>}</div>
        <div><dt className="text-ink2">{ar ? 'موعد الحل (القاهرة)' : 'Resolution due (Cairo)'}</dt><dd>{deadline(row.resolution_due_at,closed)}</dd></div>
      </dl>
      {row.reason_code === 'food_safety' && !closed && <p className="text-sm font-semibold text-red">{ar ? 'اتبع إجراءات سلامة الطعام وسجّل ما تم اتخاذه قبل إغلاق البلاغ.' : 'Follow the food-safety incident procedure and record the action taken before resolving.'}</p>}
      {!closed && !row.owner_id && <button className={primary} disabled={busy} onClick={() => run(async () => { await rpc('claim_support_case',{ p_case_id: caseId }); })}>{ar ? 'استلام البلاغ' : 'Claim case'}</button>}
      {!closed && row.owner_id && <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy} onClick={() => {
          if (!mine && transfer !== row.owner_id) { setTransfer(row.owner_id); return; }
          void run(async () => { await rpc('release_support_case',{ p_case_id: caseId,p_expected_owner: row.owner_id }); setTransfer(null); });
        }}>{mine ? (ar ? 'إعادة البلاغ للفريق' : 'Release case') : transfer === row.owner_id ? (ar ? 'تأكيد الإعادة للفريق' : 'Confirm release to team') : (ar ? 'إعادة التعيين للفريق' : 'Return to team')}</button>
        {transfer === row.owner_id && !mine && <button className={button} onClick={() => setTransfer(null)}>{ar ? 'تراجع' : 'Cancel'}</button>}
      </div>}
      {closed && <div className="text-sm"><strong>{label(row.resolution_code,ar)}</strong>{row.resolution_note && <p className="whitespace-pre-wrap break-words">{row.resolution_note}</p>}</div>}
    </div>}
    <section aria-label={ar ? 'سجل الرسائل' : 'Message history'} className="space-y-2">
      {historyError && <p role="alert">{ar ? 'تعذّر تحديث المحادثة أو حالة القراءة.' : 'Conversation or read status could not refresh.'}{' '}
        <button className={button} onClick={refresh}>{ar ? 'إعادة المحاولة' : 'Retry'}</button></p>}
      {messages === null && !historyError && <p role="status">{ar ? 'جارٍ تحميل المحادثة…' : 'Loading conversation…'}</p>}
      {messages?.length === 0 && <p>{ar ? 'لا توجد رسائل بعد.' : 'No messages yet.'}</p>}
      {earlierCustomer && currentHistory && <div className="rounded-xl bg-bg p-3 text-sm">
        <strong>{ar ? 'آخر رسالة من العميل' : 'Latest customer message'}</strong>
        <p className="whitespace-pre-wrap break-words" dir="auto">{earlierCustomer.body}</p>
      </div>}
      <ol className="max-h-[42vh] space-y-2 overflow-y-auto" ref={el => {
        if (el && !historyPage && el.dataset.last !== (messages?.at(-1)?.id ?? '')) {
          el.dataset.last=messages?.at(-1)?.id ?? ''; el.scrollTop=el.scrollHeight;
        }
      }}>
        {messages?.map(m => <li key={m.id} className={'max-w-[88%] rounded-xl px-3 py-2 text-sm ' + (m.from_support ? 'ms-auto bg-sand' : 'bg-bg')}>
          <span className="block text-xs font-semibold text-ink2">{m.from_support ? (m.automatic ? (ar ? 'رد تلقائي' : 'Automatic reply') : (ar ? 'الدعم' : 'Support')) : row.customer_name || (ar ? 'العميل' : 'Customer')}</span>
          <span className="whitespace-pre-wrap break-words" dir="auto">{m.body}</span>
        </li>)}
      </ol>
      {(more || historyPage>0) && <div className="flex gap-2">
        <button className={button} disabled={!more} onClick={() => { setMessages(null); setHistoryPage(n => n + 1); }}>{ar ? 'رسائل أقدم' : 'Older messages'}</button>
        <button className={button} disabled={historyPage===0} onClick={() => { setMessages(null); setHistoryPage(n => n - 1); }}>{ar ? 'رسائل أحدث' : 'Newer messages'}</button></div>}
    </section>
    {canReply && <form className="space-y-2" onSubmit={e => { e.preventDefault(); void reply(); }}>
      <label className="block text-sm font-semibold">{ar ? 'رد على العميل' : 'Reply to customer'}
        <textarea dir="auto" className={field} value={draft} onChange={e => setDraft(e.target.value)} rows={2} maxLength={1800} disabled={busy} /></label>
      <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={busy || !draft.trim()}>{ar ? 'إرسال الرد' : 'Send reply'}</button>
        {canDismiss && <button type="button" className={button} disabled={busy || !!draft.trim()} onClick={() => void noReplyNeeded()}>{ar ? 'لا تحتاج إلى رد' : 'No reply needed'}</button>}
      </div>
    </form>}
    {showReview && <div role="alert">
      <p>{ar ? 'وصلت رسالة جديدة من العميل. اقرأها أولًا.' : 'The customer has just written again. Read the new message first.'}</p>
      <button type="button" className={button} disabled={busy} onClick={() => { setReviewed(seenId); setError(null); }}>
        {ar ? 'راجعت أحدث رسالة' : 'I reviewed the latest message'}
      </button>
    </div>}
    {caseId && mine && !closed && <details className="rounded-lg border border-line p-3">
      <summary className="cursor-pointer font-semibold">{ar ? 'تسجيل الحل' : 'Record resolution'}</summary>
      <form className="mt-3 space-y-2" onChange={() => {
        if (currentHistory && reviewed === undefined) setReviewed(seenId);
      }} onSubmit={e => { e.preventDefault(); void resolve(); }}>
        <p className="text-sm text-ink2">{ar ? 'سجّل النتيجة بعد إتمام أي استرداد أو إضافة رصيد أو إعادة توصيل.' : 'Record the outcome after completing any refund, credit, or redelivery.'}</p>
        <label className="block text-sm">{ar ? 'النتيجة' : 'Outcome'}<select aria-label={ar ? 'النتيجة' : 'Outcome'} className={field} required value={code} onChange={e => setCode(e.target.value)}>
          <option value="">{ar ? 'اختر النتيجة' : 'Choose an outcome'}</option>{resolutions.map(r => <option key={r} value={r}>{label(r,ar)}</option>)}</select></label>
        <label className="block text-sm">{ar ? 'الإجراء المتخذ' : 'Action taken'}<textarea dir="auto" className={field} value={note} onChange={e => setNote(e.target.value)} maxLength={2000} required={row.reason_code==='food_safety'} /></label>
        {historyPage > 0 && <p>{ar ? 'ارجع إلى أحدث الرسائل قبل الحل.' : 'Return to the newest messages before resolving.'}</p>}
        <button className={button} disabled={busy || !currentHistory || needsReview || !code || (row.reason_code==='food_safety' && !note.trim())}>{ar ? 'حل البلاغ' : 'Resolve case'}</button>
      </form>
    </details>}
    {error != null && !(showReview && hasErrorMarker(error,'NEW_MESSAGE')) &&
      <p role="alert" className="text-sm font-semibold text-red">{actionError}</p>}
  </div>;
}
