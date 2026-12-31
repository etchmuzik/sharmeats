'use client';

import { useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { hasErrorMarker } from '@/lib/displayError';
import type { MenuItem } from '@/lib/types';
import { useMerchantLanguage } from '../MerchantLanguage';

export type RefreshMenu = () => Promise<MenuItem[] | null>;

export function DishStock({ item, refresh }: { item: MenuItem; refresh: RefreshMenu }) {
  const { text, language } = useMerchantLanguage();
  const [working, setWorking] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [feedback, setFeedback] = useState<'checked' | 'different' | 'review' | null>(null);
  const [minutes, setMinutes] = useState('30');
  const locked = useRef(false);
  const latestItem = useRef(item);
  latestItem.current = item;
  const uncertainAt = useRef<MenuItem | null>(null);
  useEffect(() => {
    if (uncertainAt.current && item !== uncertainAt.current) {
      uncertainAt.current = null;
      setUnknown(false);
      setFeedback('checked');
    }
  }, [item]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function change(available?: boolean, duration?: number) {
    if (locked.current || (unknown && available !== undefined)) return;
    locked.current = true;
    setWorking(true);
    setFeedback(null);
    let refused: unknown = null;
    try {
      if (available !== undefined) {
        try {
          refused = (await createSupabaseBrowserClient().rpc('merchant_set_menu_item_available', {
            p_item_id: item.id, p_available: available, ...(duration !== undefined && { p_duration_minutes: duration }),
          })).error;
        } catch {
          // The server may have saved this change before the connection dropped.
        }
      }
      const updated = (await refresh())?.find(row => row.id === item.id);
      if (!updated) throw new Error('Dish stock not verified');
      if (mounted.current) {
        uncertainAt.current = null;
        setUnknown(false);
        const matches = available === undefined || (updated.is_available === available &&
          (available || Boolean(updated.restock_at) === (duration !== undefined)));
        setFeedback(matches ? 'checked' : hasErrorMarker(refused, 'PRODUCT_REVIEW_REQUIRED') ? 'review' : 'different');
      }
    } catch {
      if (mounted.current) {
        uncertainAt.current = latestItem.current;
        setUnknown(true);
      }
    } finally {
      locked.current = false;
      if (mounted.current) setWorking(false);
    }
  }

  const count = Number(minutes);
  const valid = minutes.trim() !== '' && Number.isInteger(count) && count >= 1 && count <= 10080;
  const label = unknown ? text('Stock unconfirmed', 'التوفر غير مؤكد') : item.is_available
    ? text('In stock', 'متوفر') : text('Sold out', 'غير متوفر');
  const timer = !item.is_available && item.restock_at;
  const btn = 'min-h-11 rounded-lg border border-line px-3 py-1.5 font-semibold';
  return <details className="border-b border-line px-3 py-1 text-sm" dir={language === 'ar' ? 'rtl' : 'ltr'}>
    <summary className="min-h-11 cursor-pointer py-2 font-semibold" aria-label={text('Dish stock', 'توفر الصنف') + ' · ' + item.name + ' · ' + label}>
      {label}{timer && <> · {text('Restocks', 'يتوفر عند')} <time dateTime={timer}>{new Date(timer).toLocaleString(language === 'ar' ? 'ar-EG' : 'en-GB', {
        timeZone: 'Africa/Cairo', weekday: 'short', hour: '2-digit', minute: '2-digit',
      })}</time> {text('(Cairo)', '(القاهرة)')}</>}
    </summary>
    {unknown ? <div role="alert" className="pb-2">{text('Check what the kitchen saved before changing stock again.', 'تحقق من التوفر المسجل قبل إجراء تغيير آخر.')}
      {' '}<button type="button" className={btn} disabled={working} onClick={() => change()}>{text('Check stock', 'تحقق من التوفر')}</button></div> :
      <fieldset disabled={working} className="space-y-2 pb-3">
        <legend className="sr-only">{text('Stock for', 'توفر')} <bdi>{item.name}</bdi></legend>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1">{text('Sold out for (minutes)', 'مدة عدم التوفر (بالدقائق)')}
            <input className="min-h-11 w-24 rounded-lg border border-line px-2" type="number" min="1" max="10080" step="1" value={minutes}
              onChange={event => setMinutes(event.target.value)} /></label>
          <button type="button" className={btn} disabled={!valid} onClick={() => change(false, count)}>{text('Set restock timer', 'ضبط مؤقت التوفر')}</button>
        </div>
        <div className="flex flex-wrap gap-2">
          {!item.is_available && <button type="button" className={btn} onClick={() => change(true)}>{text('Mark available now', 'إتاحة الصنف الآن')}</button>}
          {(item.is_available || timer) && <button type="button" className={btn} onClick={() => change(false)}>{text('Keep sold out until I restock', 'إبقاء الصنف غير متوفر حتى أفعّله')}</button>}
        </div>
      </fieldset>}
    {feedback && <p role="status" className="pb-2">{feedback === 'review' ? text('Our team reviews this product before it can go on sale. No medicine, alcohol, tobacco or vapes', 'يراجع فريقنا هذا المنتج قبل عرضه للبيع. بدون أدوية أو كحول أو تبغ أو سجائر إلكترونية') : feedback === 'different' ? text('The requested change was not confirmed. Current stock', 'لم يتأكد التغيير المطلوب. التوفر الحالي') : text('Current stock verified', 'تم التحقق من التوفر الحالي')} · {label}</p>}
  </details>;
}
