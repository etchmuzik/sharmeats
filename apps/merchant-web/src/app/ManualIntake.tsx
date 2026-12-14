'use client';

import { useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { useMerchantLanguage } from './MerchantLanguage';

export function ManualIntake({ restaurantId, open, editable, onConfirmed }: {
  restaurantId: string; open: boolean; editable: boolean; onConfirmed: (open: boolean) => void;
}) {
  const { text } = useMerchantLanguage();
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [unchanged, setUnchanged] = useState(false);
  const locked = useRef(false);
  const active = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  async function toggle() {
    if (!editable || locked.current) return;
    const db = createSupabaseBrowserClient();
    async function read() {
      const { data, error } = await db.from('restaurants').select('is_open').eq('id', restaurantId).single();
      if (error || typeof data?.is_open !== 'boolean') throw error ?? new Error('Intake unavailable');
      return data.is_open as boolean;
    }
    locked.current = true;
    setBusy(true);
    setUnchanged(false);
    try {
      const before = await read();
      if (!active.current) return;
      if (unknown || before !== open) {
        onConfirmed(before);
        setUnknown(false);
        return;
      }
      try {
        await db.from('restaurants').update({ is_open: !before }).eq('id', restaurantId).eq('is_open', before);
      } catch {
        // A lost response can follow a committed change. The read below settles the result.
      }
      const recorded = await read();
      if (active.current) {
        onConfirmed(recorded);
        setUnchanged(recorded === before);
        setUnknown(false);
      }
    } catch {
      if (active.current) setUnknown(true);
    } finally { locked.current = false; if (active.current) setBusy(false); }
  }

  if (!editable) return <span className={'intake-control ' + (open ? 'intake-open' : 'intake-closed')}>
    {open ? text('Manual intake enabled', 'استقبال الطلبات مفعّل يدويًا') : text('Manually paused', 'متوقف يدويًا')}</span>;
  return <div className="intake-action">
    <button type="button" disabled={busy} aria-pressed={!open} onClick={toggle} className={'intake-control ' + (open ? 'intake-open' : 'intake-closed')}>
      {busy ? text('Checking…', 'جارٍ التحقق…') : unknown ? text('Check intake status', 'تحقق من حالة الاستقبال')
        : open ? text('Pause new orders', 'أوقف الطلبات الجديدة') : text('Open for orders', 'افتح لاستقبال الطلبات')}
    </button>
    {(unknown || unchanged) && <small role="status">{unknown ? text('Current intake needs verification.', 'يلزم التحقق من حالة الاستقبال.')
      : text('No change. Check visibility and onboarding with operations.', 'لم يتغير الوضع. راجع ظهور المطعم والتفعيل مع فريق التشغيل.')}</small>}
  </div>;
}
