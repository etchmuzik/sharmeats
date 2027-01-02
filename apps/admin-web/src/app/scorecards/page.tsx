'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { mfaGate, mfaRouteRedirect } from '@/lib/mfa';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { SignOutButton } from '../SignOutButton';
import { ScorecardOrders, type Drilldown } from './ScorecardOrders';
import './scorecards.css';

interface Scorecard {
  restaurant_id: string;
  restaurant_name: string;
  orders: number;
  acceptance_rate: number | null;
  reject_rate: number | null;
  cancel_rate: number | null;
  on_time_rate: number | null;
  avg_prep_minutes: number | null;
  avg_food_rating: number | null;
}

type Access = 'checking' | 'allowed' | 'denied' | 'unknown';
type State = 'loading' | 'ready' | 'error' | 'offline';

export default function ScorecardsPage() {
  const router = useRouter();
  const [detail, open] = useState<Drilldown>();
  const { arabic, label, toggleLanguage } = useOpsLanguage();
  const [access, setAccess] = useState<Access>('checking');
  const [days, setDays] = useState(30);
  const [state, setState] = useState<State>('loading');
  const [snapshot, setSnapshot] = useState<{ days: number; rows: Scorecard[]; at: Date } | null>(null);
  const request = useRef(0);
  const invalidate = useCallback(() => { ++request.current; }, []);
  const accountId = useRef<string | null>(null);
  const [accountRevision, setAccountRevision] = useState(0);
  const client = createSupabaseBrowserClient();
  const refresh = useCallback(async () => {
    const seq = ++request.current;
    if (!navigator.onLine) { setState('offline'); return; }
    setState('loading');
    let verified = false;
    try {
      const { data: { session }, error: sessionError } = await client.auth.getSession();
      if (seq !== request.current) return;
      if (sessionError) throw sessionError;
      if (!session) { setAccess('denied'); setSnapshot(null); router.replace('/login'); return; }
      if (accountId.current !== session.user.id) {
        accountId.current = session.user.id;
        setSnapshot(null);
        setAccess('checking');
      }
      const [profile, assurance] = await Promise.all([
        client.from('users').select('role').eq('id', session.user.id).single(),
        client.auth.mfa.getAuthenticatorAssuranceLevel(),
      ]);
      if (seq !== request.current) return;
      if (profile.error || assurance.error || !profile.data?.role || !assurance.data) throw new Error('Access check unavailable');
      if (profile.data.role !== 'admin') { setSnapshot(null); setAccess('denied'); return; }
      const gate = mfaGate(assurance.data.currentLevel, assurance.data.nextLevel, { enrollmentRequired: true });
      if (gate === 'indeterminate') throw new Error('Assurance unavailable');
      const redirect = mfaRouteRedirect('/scorecards', 'admin', gate);
      if (redirect) { setSnapshot(null); setAccess('denied'); router.replace(redirect); return; }
      verified = true;
      setAccess('allowed');
      const { data, error } = await client.rpc('all_restaurant_scorecards', { p_days: days });
      if (seq !== request.current) return;
      if (error?.code === '42501' || /NOT_AUTHORIZED|ADMIN_REQUIRED/.test(error?.message ?? '')) {
        setSnapshot(null); setAccess('denied'); return;
      }
      if (error || !Array.isArray(data)) throw new Error('Scorecards unavailable');
      setSnapshot({ days, rows: data as Scorecard[], at: new Date() });
      setState('ready');
    } catch {
      if (seq !== request.current) return;
      if (!verified) { setAccess('unknown'); setSnapshot(null); }
      setState(navigator.onLine ? 'error' : 'offline');
    }
  }, [client, days, router]);

  useEffect(() => {
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      const id = session?.user.id ?? null;
      if (event !== 'SIGNED_OUT' && (accountId.current === null || id === accountId.current)) return;
      invalidate();
      accountId.current = id;
      setSnapshot(null);
      if (!id) {
        setAccess('denied');
        router.replace('/login');
      } else {
        open(undefined);
        setAccess('checking');
        setAccountRevision(value => value + 1);
      }
    });
    return () => subscription.unsubscribe();
  }, [client, router, invalidate]);

  useEffect(() => {
    void refresh();
    const visible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const offline = () => { invalidate(); setState('offline'); };
    window.addEventListener('online', refresh);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visible);
    return () => {
      invalidate();
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [refresh, accountRevision, invalidate]);

  const current = access === 'allowed' && snapshot?.days === days ? snapshot : null;
  const locale = arabic ? 'ar-EG' : 'en-GB';
  const integer = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const headings = [
    label('Orders', 'الطلبات'), label('Accepted', 'القبول'), label('Rejected', 'الرفض'), label('Cancelled', 'الإلغاء'),
    label('On time', 'التوصيل في الموعد'), label('Average prep', 'متوسط التحضير'), label('Food rating', 'تقييم الطعام'),
  ];
  const unavailable = label('No measured result', 'لا تتوفر نتيجة مقاسة');
  const formatted = (n: number | null, format: Intl.NumberFormat, suffix = '') => n === null ? null : format.format(n) + suffix;

  return <main className="scorecards-page" dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'}>
    <header className="scorecards-head">
      <h1>{label('Restaurant scorecards', 'مؤشرات أداء المطاعم')}</h1>
      <button type="button" lang={arabic ? 'en' : 'ar'} onClick={toggleLanguage}>{arabic ? 'English' : 'العربية'}</button>
    </header>
    {access === 'denied' ? <section className="scorecards-notice">
      <h2>{label('Admin access required', 'يلزم حساب مسؤول')}</h2>
      <Link href="/">{label('Back to dispatch', 'العودة إلى التوزيع')}</Link> <SignOutButton />
    </section> : <>
      <div className="scorecards-tools">
        <div role="group" aria-label={label('Reporting period', 'فترة التقرير')} className="scorecards-periods">
          {[7, 30, 90].map(value => <button type="button" key={value} aria-pressed={value === days} onClick={() => { open(undefined); setDays(value); }}>
            {integer.format(value)} {label('days', value === 7 ? 'أيام' : 'يومًا')}
          </button>)}
        </div>
        <button type="button" onClick={refresh} disabled={state === 'loading'}>{label('Refresh', 'تحديث')}</button>
      </div>
      <div role="status" className="scorecards-status">
        {state === 'loading' && label('Loading scorecards…', 'جارٍ تحميل مؤشرات الأداء…')}
        {state === 'offline' && label('Offline. Data will refresh when you reconnect.', 'أنت غير متصل. سيتم التحديث عند عودة الاتصال.')}
        {state === 'error' && (access === 'unknown'
          ? label('Could not verify admin access. Try refreshing.', 'تعذّر التحقق من صلاحية المسؤول. أعد التحديث.')
          : label('Could not refresh this report. Try again.', 'تعذّر تحديث هذا التقرير. حاول مرة أخرى.'))}
        {current && <span>{label('Last updated', 'آخر تحديث')} <time dateTime={current.at.toISOString()}>
          {current.at.toLocaleString(locale, { timeZone: 'Africa/Cairo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} {label('Cairo time', 'بتوقيت القاهرة')}
        </time></span>}
      </div>
      {current && detail && <ScorecardOrders restaurant={detail} days={days} close={()=>open(undefined)} />}
      {current && (current.rows.length === 0
        ? <p className="scorecards-notice">{label('No restaurant orders in this period.', 'لا توجد طلبات للمطاعم في هذه الفترة.')}</p>
        : <table role="table" className="scorecards-table" aria-label={label('Restaurant performance', 'أداء المطاعم')}>
          <thead><tr><th scope="col">{label('Restaurant', 'المطعم')}</th>{headings.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
          <tbody>{current.rows.map(row => {
            const values = [integer.format(row.orders), formatted(row.acceptance_rate, percent), formatted(row.reject_rate, percent),
              formatted(row.cancel_rate, percent), formatted(row.on_time_rate, percent),
              formatted(row.avg_prep_minutes, number, label(' min', ' د')), formatted(row.avg_food_rating, number, ' / ' + integer.format(5))];
            const attention = [false, false, (row.reject_rate ?? 0) >= .1, (row.cancel_rate ?? 0) >= .1,
              row.on_time_rate !== null && row.on_time_rate < .8, false, row.avg_food_rating !== null && row.avg_food_rating < 4];
            function inspect(metric: string) { open({ id:row.restaurant_id, name:row.restaurant_name, metric }); }
            const metrics = ['all','all','rejected','cancelled','late','all','rating'];
            return <tr key={row.restaurant_id}><th scope="row"><bdi>{row.restaurant_name}</bdi></th>
              {values.map((value, i) => <td key={headings[i]} className={attention[i] ? 'scorecards-attention' : undefined}>
                <span className="scorecards-cell-label" aria-hidden>{headings[i]}</span>
                {value === null ? <><span aria-hidden>—</span><span className="sr-only">{unavailable}</span></> :
                  i===0 || attention[i] ? <button className="scorecard-open" type="button" onClick={()=>inspect(metrics[i])}
                    aria-label={label('View orders','عرض الطلبات')+' · '+row.restaurant_name+' · '+headings[i]+' '+value}>
                    <bdi>{value}</bdi></button> : <bdi>{value}</bdi>}
              </td>)}</tr>;
          })}</tbody>
        </table>)}
      {current && current.rows.length > 0 && <details className="scorecards-definitions">
        <summary>{label('How the measures are calculated', 'كيف تُحسب المؤشرات؟')}</summary>
        <p>{label('Acceptance counts recorded booking decisions. Average prep runs from confirmed cooking start to confirmed readiness. On-time delivery compares the recorded delivery time with the promised arrival. Orders that lack the timestamps for a measure do not enter its average or rate.',
          'يُحسب القبول من القرارات المسجّلة على الطلبات. يُحسب متوسط التحضير من تأكيد بدء الطهي إلى تأكيد الجاهزية. ويُقارن وقت التسليم المسجّل بموعد الوصول الموعود. يحتاج كل مؤشر إلى الأوقات المسجّلة الخاصة به.')}</p>
      </details>}
    </>}
  </main>;
}
