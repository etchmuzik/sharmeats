'use client';

import { useEffect, useState } from 'react';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { historyLabel, type OpsEvent } from './DispatchExceptions';

export function OrderHistory({ id, code }: { id: string; code: string }) {
  const { label, arabic } = useOpsLanguage();
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<OpsEvent[] | 'loading' | 'error'>('loading');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      try {
        const { data, error } = await createSupabaseBrowserClient()
          .rpc('order_ops_exception_history', { p_order_id: id }).abortSignal(controller.signal);
        if (!controller.signal.aborted) setEvents(error || !Array.isArray(data) ? 'error' : data);
      } catch {
        if (!controller.signal.aborted) setEvents('error');
      }
    }
    void load();
    return () => controller.abort();
  }, [id, open, revision]);

  return <div className="order-history">
    <button className="underline" type="button" aria-expanded={open}
      aria-label={label(`History for ${code}`, `سجل الطلب ${code}`)}
      onClick={() => { setEvents('loading'); setOpen(!open); }}>{label('History','السجل')}</button>
    {open && <div className="history-body">
      {events === 'loading' ? <p role="status">{label('Loading history…','جارٍ تحميل السجل…')}</p> : <>
        <button className="underline" onClick={() => { setEvents('loading'); setRevision(n => n + 1); }}>
          {events === 'error' ? label('History unavailable. Retry','السجل غير متاح. أعد المحاولة') : label('Refresh history','تحديث السجل')}
        </button>
        {Array.isArray(events) && (events.length ? <ol>
          {events.map((event, index) => <li key={index}>
            <time dateTime={event.happened_at}>{new Date(event.happened_at).toLocaleString(arabic ? 'ar-EG' : 'en-GB',
              { timeZone:'Africa/Cairo', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' })}</time>
            {' · '}{historyLabel(event.event, arabic)}{event.actor && ' · ' + historyLabel(event.actor, arabic)}
          </li>)}
        </ol> : <p>{label('No recorded events.','لا توجد أحداث مسجلة.')}</p>)}
      </>}
    </div>}
  </div>;
}
