'use client';

import { useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useMerchantLanguage } from './MerchantLanguage';

type Issue = { id: string; kind: string; status: string; response: string | null; deadline_at: string; actions: string[] };

export function HandoffRequest({ orderId, issueId }: { orderId: string; issueId: string }) {
  const { text, language } = useMerchantLanguage();
  const [issue, setIssue] = useState<Issue | null>();
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const writing = useRef(false);
  useEffect(() => {
    let mounted = true;
    async function read() {
      if (writing.current) return;
      const request = ++generation.current;
      try {
        const { data, error } = await createSupabaseBrowserClient().rpc('get_order_handoff_issue', {p_order_id: orderId});
        if (error) throw error;
        if (mounted && request === generation.current) {
          setIssue(data?.id === issueId && data.kind === 'restaurant_closed' ? data : null);
          setFailed(false);
        }
      } catch { if (mounted && request === generation.current) setFailed(true); }
    }
    void read();
    const timer = setInterval(read, 15_000);
    window.addEventListener('focus', read);
    return () => { mounted = false; clearInterval(timer); window.removeEventListener('focus', read); };
  }, [orderId, issueId, refresh]);

  async function respond(action: 'available' | 'need_help') {
    if (writing.current || !issue?.actions.includes(action)) return;
    writing.current = true;
    generation.current++;
    setSaving(true);
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('respond_order_handoff_issue', {p_issue_id: issueId, p_action: action});
      if (error || data?.id !== issueId) throw error ?? new Error('Missing handoff receipt');
      setIssue(data);
      setFailed(false);
    } catch { setFailed(true); }
    finally { writing.current = false; setSaving(false); }
  }

  if (issue === null || issue?.status === 'resolved') return null;
  const button = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';
  return <section className="my-2 space-y-2 rounded-xl border border-amber p-3">
    <h4 className="font-bold">{text('Driver needs pickup confirmation', 'السائق يحتاج تأكيد الاستلام')}</h4>
    {failed ? <div role="alert">{text('Could not confirm the handoff request.', 'تعذر تأكيد طلب الاستلام.')} <button className={button} onClick={() => setRefresh(v => v + 1)}>{text('Refresh request', 'تحديث الطلب')}</button></div> :
      !issue ? <p role="status">{text('Checking the request…', 'جارٍ التحقق من الطلب…')}</p> : <>
        <p role="status">{issue.status === 'escalated' ? text('Dispatch is following up.', 'فريق التوزيع يتابع الطلب.') :
          issue.response === 'available' ? text('Driver notified. They will confirm when contact is restored.', 'تم إبلاغ السائق. سيؤكد عند التواصل معكم.') :
          text('The driver reported the kitchen closed. Confirm whether staff can meet them.', 'أبلغ السائق أن المطبخ مغلق. أكّد إن كان بالإمكان مقابلته.')}</p>
        {issue.actions.includes('available') && <div className="space-y-2">
          <p className="text-xs text-ink2">{text('Reply by', 'موعد الرد')} <time dateTime={issue.deadline_at}>{new Date(issue.deadline_at).toLocaleTimeString(language, {hour:'2-digit', minute:'2-digit', timeZone:'Africa/Cairo'})}</time> {text('(Cairo)', '(القاهرة)')}</p>
          <div className="flex flex-wrap gap-2"><button className={button} disabled={saving} onClick={() => respond('available')}>{text('Staff can meet the driver', 'يمكننا مقابلة السائق')}</button>
            <button className={button} disabled={saving} onClick={() => respond('need_help')}>{text('Request dispatch help', 'طلب مساعدة التوزيع')}</button></div>
        </div>}
      </>}
  </section>;
}
