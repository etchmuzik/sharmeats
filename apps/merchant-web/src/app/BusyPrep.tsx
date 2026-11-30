"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useMerchantLanguage } from './MerchantLanguage';

type Window = { busy_until: string | null; busy_extra_minutes: number };

export function BusyPrep({ restaurantId, editable }: { restaurantId: string; editable: boolean }) {
  const { text, language } = useMerchantLanguage();
  const [value, setValue] = useState<Window | null>(null);
  const [failed, setFailed] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const sequence = useRef(0);
  const locked = useRef(false);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const { data, error } = await createSupabaseBrowserClient().from('restaurants')
        .select('busy_until,busy_extra_minutes').eq('id', restaurantId).single();
      if (error || !data) throw error ?? new Error('Missing restaurant');
      if (request === sequence.current) { setValue(data as Window); setFailed(false); setNow(Date.now()); }
    } catch {
      if (request === sequence.current) setFailed(true);
    }
  }, [restaurantId]);

  useEffect(() => {
    void load();
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    const timer = setInterval(onVisible, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    return () => { sequence.current++; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [load]);

  const until = value?.busy_until ? Date.parse(value.busy_until) : 0;
  useEffect(() => {
    if (until <= Date.now()) return;
    const timer = setTimeout(() => setNow(Date.now()), until - Date.now());
    return () => clearTimeout(timer);
  }, [until]);
  const extra = value?.busy_extra_minutes ?? 0;
  const active = until > now && extra > 0;
  const time = active ? new Date(until).toLocaleTimeString(language, { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' }) : '';
  async function apply(minutes: number) {
    if (!editable || locked.current) return;
    locked.current = true;
    setBusy(true);
    setUnconfirmed(false);
    try {
      const { error } = await createSupabaseBrowserClient().rpc('set_busy_mode', {
        p_restaurant_id: restaurantId, p_extra_minutes: minutes, p_duration_minutes: 60,
      });
      if (error) throw error;
    } catch {
      setUnconfirmed(true);
    } finally {
      await load();
      locked.current = false;
      setBusy(false);
    }
  }
  const button = 'rounded-lg border border-line px-3 py-2 font-semibold disabled:opacity-50';
  const status = failed ? text('Could not verify prep time', 'تعذر التحقق من وقت التحضير') :
    !value ? text('Checking prep time…', 'جارٍ التحقق من وقت التحضير…') :
    active ? text(`Adding ${extra} min until ${time} (Cairo time)`, `إضافة ${extra} دقيقة حتى ${time} بتوقيت القاهرة`) :
      text('Standard prep time', 'وقت التحضير المعتاد');
  return <details className="mb-3 rounded-xl border border-line bg-white px-4 py-2 text-sm">
    <summary className="cursor-pointer py-1 font-semibold">{text('Kitchen prep time', 'وقت تحضير الطلبات')} · {status}</summary>
    {failed ? <button className={button} onClick={load}>{text('Retry', 'إعادة المحاولة')}</button> : editable && value ?
      <div className="space-y-2 py-2">
        <p>{text('Extend the estimate for new orders. Standard timing returns automatically after one hour.',
          'مدّد وقت التحضير للطلبات الجديدة. يعود الوقت المعتاد تلقائياً بعد ساعة.')}</p>
        <div className="flex flex-wrap gap-2">{[15, 30].map(min => <button key={min} className={button}
          disabled={busy} onClick={() => apply(min)}>{text(`Add ${min} min for one hour`, `إضافة ${min} دقيقة لمدة ساعة`)}</button>)}
          {active && <button className={button} disabled={busy} onClick={() => apply(0)}>{text('Return to standard prep time now', 'العودة إلى وقت التحضير المعتاد الآن')}</button>}
        </div>
      </div> : null}
    {unconfirmed && <p role="alert" className="py-1 text-red">{text('Change not confirmed. Check the current prep time above before retrying.', 'لم يتأكد التغيير. راجع وقت التحضير أعلاه قبل المحاولة مرة أخرى.')}</p>}
  </details>;
}
