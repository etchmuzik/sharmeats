'use client';

import { hasErrorMarker } from '@/lib/displayError';

import { useEffect, useRef, useState } from 'react';
import { useMerchantLanguage } from './MerchantLanguage';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

/** One row of restaurant_scorecard (077:21-35). Every metric is nullable. */
interface Scorecard {
  orders: number | null;
  delivered: number | null;
  acceptance_rate: number | null;
  reject_rate: number | null;
  cancel_rate: number | null;
  on_time_rate: number | null;
  avg_prep_minutes: number | null;
  avg_food_rating: number | null;
}

const WINDOW_DAYS = 30;

/**
 * Higher-is-better metrics turn amber below `warn`. Null is never coloured —
 * "no data yet" is not "bad".
 */
function toneUp(value: number | null | undefined, warn: number): string {
  if (value === null || value === undefined) return 'text-ink3';
  return value < warn ? 'text-red' : 'text-ink';
}

export function ScorecardCard({ restaurantId }: { restaurantId: string }) {
  const { language, direction, text } = useMerchantLanguage();
  const [snapshot, setSnapshot] = useState<{ venue: string; data: Scorecard; at: Date } | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'hidden' | 'failed' | 'offline'>('loading');
  const [revision, setRevision] = useState(0);
  const currentVenue = useRef(restaurantId);
  const card = snapshot?.venue === restaurantId ? snapshot.data : null;
  const locale = language === 'ar' ? 'ar-EG' : 'en-GB';
  const perCent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const decimal = (value: number | null, digits = 0, suffix = '') => value == null ? '—' :
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value) + suffix;
  const rate = (value: number | null) => value == null ? '—' : perCent.format(value);

  useEffect(() => {
    const client = createSupabaseBrowserClient();
    let request = 0;
    if (currentVenue.current !== restaurantId) {
      currentVenue.current = restaurantId;
      setSnapshot(null);
    }
    async function refresh() {
      const seq = ++request;
      if (!navigator.onLine) { setState('offline'); return; }
      setState('loading');
      try {
        const { data, error } = await client.rpc('restaurant_scorecard', { p_restaurant_id: restaurantId, p_days: WINDOW_DAYS });
        if (seq !== request) return;
        if (error) throw error;
        if (!Array.isArray(data)) throw new Error('Invalid scorecard');
        if (!data.length) { setSnapshot(null); setState('hidden'); return; }
        const [row] = data;
        if (row?.restaurant_id !== restaurantId) throw new Error('Wrong restaurant scorecard');
        setSnapshot({ venue: restaurantId, data: row as Scorecard, at: new Date() });
        setState('ready');
      } catch (error) {
        if (seq !== request) return;
        if (hasErrorMarker(error, 'NOT_AUTHORIZED')) { setSnapshot(null); setState('hidden'); }
        else setState(navigator.onLine ? 'failed' : 'offline');
      }
    }
    const offline = () => { ++request; setState('offline'); };
    const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
    void refresh();
    window.addEventListener('offline', offline);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => {
      ++request;
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [restaurantId, revision]);

  if (state === 'hidden') return null;
  const issue = state === 'failed' ? text("Couldn't load your scorecard just now.", 'تعذّر تحميل مؤشرات أداء المطعم.')
    : state === 'offline' ? text('Offline. The scorecard will refresh when you reconnect.', 'أنت غير متصل. سيتم تحديث مؤشرات الأداء عند عودة الاتصال.') : null;
  const notice = issue && <div role="status" className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink2">
    {issue} <button type="button" className="min-h-11 rounded-lg border border-line px-3" onClick={() => setRevision(v => v + 1)}>
      {text('Retry', 'إعادة المحاولة')}
    </button></div>;

  if (!card) return <div dir={direction} lang={language} data-testid="merchant-scorecard" className="rounded-2xl border border-line bg-white p-4">
    <h2>{text('Your scorecard', 'مؤشرات أداء مطعمك')}</h2>
    {notice || <p role="status">{text('Loading scorecard…', 'جارٍ تحميل مؤشرات الأداء…')}</p>}
  </div>;

  const orders = card.orders ?? 0;

  return (
    <div dir={direction} lang={language} data-testid="merchant-scorecard" className="rounded-2xl border border-line bg-white p-4 shadow-sm">
      <div className="flex items-baseline justify-between flex-wrap gap-2">
        <h2 className="text-sm font-bold text-ink">{text('Your scorecard', 'مؤشرات أداء مطعمك')}</h2>
        <span className="text-xs text-ink3">{text('Last 30 days', 'آخر ٣٠ يومًا')}</span>
      </div>

      {notice}
      {snapshot && <p className="mt-1 text-xs text-ink3">{text('Last updated', 'آخر تحديث')} <time dateTime={snapshot.at.toISOString()}>
        {snapshot.at.toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Cairo' })} {text('Cairo time', 'بتوقيت القاهرة')}
      </time></p>}
      {orders === 0 ? (
        <p className="mt-3 text-sm text-ink2">
          {text('No orders yet in this window.', 'لا توجد طلبات في هذه الفترة.')}
        </p>
      ) : (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
            <Metric label={text('Orders', 'الطلبات')} value={decimal(orders)} />
            <Metric label={text('Delivered', 'تم تسليمها')} value={decimal(card.delivered)} />
            <Metric
              label={text('Accepted', 'القبول')}
              value={rate(card.acceptance_rate)}
              tone={toneUp(card.acceptance_rate, 0.9)}
            />
            <Metric
              label={text('On time', 'التوصيل في الموعد')}
              value={rate(card.on_time_rate)}
              tone={toneUp(card.on_time_rate, 0.8)}
            />
            <Metric label={text('Avg prep', 'متوسط التحضير')} value={decimal(card.avg_prep_minutes, 0, text(' min', ' د'))} />
            <Metric
              label={text('Food rating', 'تقييم الطعام')}
              value={decimal(card.avg_food_rating, 1)}
              tone={toneUp(card.avg_food_rating, 4)}
            />
          </dl>
          <p className="mt-3 text-xs text-ink3">
            {text('Average prep uses confirmed start and ready times. A dash means there is no measured result.',
              'يُحسب متوسط التحضير من تأكيد بدء الطهي إلى تأكيد الجاهزية. تعني الشرطة عدم توفر نتيجة مقاسة.')}
          </p>
        </>
      )}
    </div>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <dt className="text-xs text-ink3">{label}</dt>
      <dd className={`text-lg font-extrabold tabular-nums ${tone ?? 'text-ink'}`}>{value}</dd>
    </div>
  );
}
