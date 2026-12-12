'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import {
  cairoDay,
  shiftDay,
  reportingWindow,
  UNASSIGNED,
  type DeliveryReport,
  type Delivery,
  type Grain,
} from '@/lib/deliveryOperations';
import DeliveryCashFlow from '@/components/DeliveryCashFlow';
import { CompanySettings } from './CompanySettings';
import { CompletedDeliveries, ReportTables } from './ReportTables';
import { Activity } from './Activity';
import { useOpsLanguage } from '@/lib/opsLanguage';
import './delivery.css';

const pageSize = 25;
type Access = { canManage: boolean; canDispatch: boolean } | 'pending' | 'denied';
type Result = { key: string; report: DeliveryReport; deliveries: Delivery[]; updated: Date };
export default function DeliveryOperationsPage() {
  const router = useRouter();
  const { arabic, label: t, toggleLanguage } = useOpsLanguage();
  const [access, setAccess] = useState<Access>('pending');
  const [dates, setDates] = useState(() => {
    const today = cairoDay(new Date());
    return { from: shiftDay(today, -6), through: today };
  });
  const [grain, setGrain] = useState<Grain>('day');
  const [company, setCompany] = useState('');
  const [driver, setDriver] = useState('');
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const period = useMemo(() => reportingWindow(dates.from, dates.through, grain), [dates, grain]);
  const key = JSON.stringify([period, grain, company, driver, page]);

  useEffect(() => {
    const db = createSupabaseBrowserClient();
    let active = true;
    let version = 0;
    let credential: string | undefined;
    const {
      data: { subscription },
    } = db.auth.onAuthStateChange((_event, session) => {
      if (credential === session?.access_token && session) return;
      credential = session?.access_token;
      const current = ++version;
      setResult(null);
      setError(null);
      if (!session) {
        setAccess('denied');
        router.replace('/login');
        return;
      }
      setAccess('pending');
      // Let Supabase release its auth lock before the policy-backed role lookup.
      setTimeout(async () => {
        if (!active || current !== version) return;
        try {
          const { data, error } = await db.rpc('my_ops_access');
          if (!active || current !== version) return;
          const caps = data?.capabilities;
          if (error || data?.mfa_satisfied !== true || !Array.isArray(caps) ||
              (data.role !== 'admin' && data.role !== 'dispatcher') ||
              (!caps.includes('dispatch_orders') && !caps.includes('view_analytics'))) {
            setAccess('denied');
            return;
          }
          setAccess({
            canManage: data.role === 'admin' && caps.includes('manage_operations'),
            canDispatch: caps.includes('dispatch_orders'),
          });
        } catch {
          if (active && current === version) setAccess('denied');
        }
      }, 0);
    });
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [router, revision]);

  useEffect(() => {
    if (!period || typeof access !== 'object') return;
    const controller = new AbortController();
    const { signal } = controller;
    const args = {
      p_start: period.start,
      p_end: period.end,
      p_company_id: company || null,
      p_driver_id: driver || null,
    };
    async function load() {
      try {
        const db = createSupabaseBrowserClient();
        const [summary, details] = await Promise.all([
          db.rpc('delivery_operations_report', { ...args, p_grain: grain }).abortSignal(signal),
          db
            .rpc('delivery_operations_deliveries', {
              ...args,
              p_limit: pageSize + 1,
              p_offset: page * pageSize,
            })
            .abortSignal(signal),
        ]);
        if (signal.aborted) return;
        if (summary.error || details.error) throw summary.error || details.error;
        if (!summary.data || !Array.isArray(details.data)) throw new Error('INVALID_REPORT');
        setResult({ key, report: summary.data, deliveries: details.data, updated: new Date() });
        setError(null);
      } catch (e) {
        if (!signal.aborted)
          setError({
            key,
            message: safeDisplayError(e, { fallback: 'Could not refresh delivery operations. Try again.' }),
          });
      }
    }
    void load();
    return () => controller.abort();
  }, [access, period, grain, company, driver, page, key, revision]);

  useEffect(() => {
    const visibleRefresh = () => {
      if (!document.hidden) refresh();
    };
    const timer = window.setInterval(visibleRefresh, 60000);
    window.addEventListener('focus', visibleRefresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', visibleRefresh);
    };
  }, [refresh]);

  if (access === 'pending')
    return (
      <main dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'} className="delivery-page" aria-busy="true">
        {t('Loading delivery operations…','جارٍ تحميل عمليات التوصيل…')}
      </main>
    );
  if (access === 'denied')
    return (
      <main dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'} className="delivery-page">
        <h1>{t('Staff access required','مطلوب حساب موظف')}</h1>
        <p>{t('Sign in with an authorized operations account.','سجّل الدخول بحساب مخوّل.')}</p>
      </main>
    );
  const visible = result?.key === key && error?.key !== key ? result : null;
  const totals = visible?.report.buckets.reduce(
    (n, b) => ({
      placed: n.placed + b.placed,
      completed: n.completed + b.completed,
      cancelled: n.cancelled + b.cancelled,
    }),
    { placed: 0, completed: 0, cancelled: 0 },
  );
  return (
    <main dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'} className="delivery-page">
      <header>
        <div>
          <h1>{t('Delivery operations','عمليات التوصيل')}</h1>
          <p>{t('Reporting timezone · Africa/Cairo','التقارير بتوقيت القاهرة')}</p>
        </div>
        <div className="delivery-actions">
          <button onClick={toggleLanguage}>{arabic ? 'English' : 'العربية'}</button>
          {access.canManage && visible && <a href="#cash-flow">{t('Cash flow','التدفق النقدي')}</a>}
          {access.canDispatch && <Link href="/#delivery-notifications">{t('Delivery notifications','تنبيهات التوصيل')}</Link>}
          <button type="button" onClick={refresh}>
            {t('Refresh','تحديث')}
          </button>
        </div>
      </header>
      <div className="delivery-actions mb-3">
        {([1, 7, 30] as const).map(days => <button type="button" key={days} onClick={() => {
          const today = cairoDay(new Date());
          setDates({ from: shiftDay(today, 1 - days), through: today });
          setGrain(days === 1 ? 'hour' : 'day');
          setPage(0);
        }}>{days === 1 ? t('Today','اليوم') : t(`Last ${days} days`, days === 7 ? 'آخر ٧ أيام' : 'آخر ٣٠ يومًا')}</button>)}
        {(driver || company) && <button onClick={() => { setDriver(''); setCompany(''); setPage(0); }}>{t('Clear driver and company','مسح السائق والشركة')}</button>}
      </div>
      <div className="delivery-filters">
        <label>
          {t('From','من')}
          <input
            type="date"
            value={dates.from}
            onChange={(e) => {
              setPage(0);
              setDates({ ...dates, from: e.target.value });
            }}
          />
        </label>
        <label>
          {t('Through','حتى')}
          <input
            type="date"
            value={dates.through}
            onChange={(e) => {
              setPage(0);
              setDates({ ...dates, through: e.target.value });
            }}
          />
        </label>
        <label>
          {t('Group orders by','تجميع الطلبات حسب')}
          <select
            aria-label={t('Group orders by','تجميع الطلبات حسب')}
            value={grain}
            onChange={(e) => {
              setPage(0);
              setGrain(e.target.value as Grain);
            }}
          >
            <option value="hour">{t('Hour','ساعة')}</option>
            <option value="day">{t('Day','يوم')}</option>
            <option value="week">{t('Week','أسبوع')}</option>
            <option value="month">{t('Month','شهر')}</option>
          </select>
        </label>
        <label>
          {t('Delivery company','شركة التوصيل')}
          <select
            aria-label={t('Delivery company','شركة التوصيل')}
            value={company}
            onChange={(e) => {
              setPage(0);
              setCompany(e.target.value);
            }}
          >
            <option value="">{t('All companies','كل الشركات')}</option>
            <option value={UNASSIGNED}>{t('Unassigned company','بدون شركة')}</option>
            {result?.report.company_options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Driver','السائق')}
          <select
            aria-label={t('Driver','السائق')}
            value={driver}
            onChange={(e) => {
              setPage(0);
              setDriver(e.target.value);
            }}
          >
            <option value="">{t('All drivers','كل السائقين')}</option>
            <option value={UNASSIGNED}>{t('Unassigned driver','بدون سائق')}</option>
            {result?.report.driver_options.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!period ? (
        <p role="alert">{t(`Choose a valid date range of up to ${grain === 'hour' ? 31 : 366} days.`, `اختر فترة صحيحة لا تتجاوز ${grain === 'hour' ? 31 : 366} يومًا.`)}</p>
      ) : error?.key === key ? (
        <p role="alert">{error.message}</p>
      ) : !visible || !totals ? (
        <p role="status">{t('Loading report…','جارٍ تحميل التقرير…')}</p>
      ) : (
        <>
          <div className="delivery-kpis">
            {(Object.keys(totals) as (keyof typeof totals)[]).map((label) => (
              <section key={label}>
                <h2>{arabic ? { placed:'واردة', completed:'مكتملة', cancelled:'ملغاة' }[label] : label}</h2>
                <strong>{totals[label].toLocaleString(arabic ? 'ar-EG' : 'en-GB')}</strong>
              </section>
            ))}
          </div>
          <p className="delivery-updated">
            {t('Updated','آخر تحديث')} {visible.updated.toLocaleTimeString(arabic ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo' })} {t('Cairo · Refreshes every minute','بتوقيت القاهرة · يتجدد كل دقيقة')}
          </p>
          {visible.report.undated_terminal_orders > 0 && (
            <p>
              {visible.report.undated_terminal_orders} orders placed in this period have no recorded terminal
              time and cannot be assigned to a completion or cancellation period.
            </p>
          )}
          <Activity report={visible.report} onDriver={id => { setPage(0); setDriver(id); }} />
          <ReportTables report={visible.report} admin={access.canManage} grain={grain} />
          <CompletedDeliveries rows={visible.deliveries.slice(0, pageSize)} />
          {(page > 0 || visible.deliveries.length > pageSize) && (
            <nav aria-label="Completed delivery pages">
              <button disabled={!page} onClick={() => setPage((p) => p - 1)}>
                {t('Previous','السابق')}
              </button>{' '}
              {t('Page','صفحة')} {page + 1}{' '}
              <button disabled={visible.deliveries.length <= pageSize} onClick={() => setPage((p) => p + 1)}>
                {t('Next','التالي')}
              </button>
            </nav>
          )}
          {access.canManage && (
            <>
              <DeliveryCashFlow
                start={period.start}
                end={period.end}
                companyId={company || null}
                driverId={driver || null}
                refreshToken={revision}
              />
              <CompanySettings
                companies={visible.report.company_options}
                drivers={visible.report.driver_options}
                refresh={refresh}
              />
            </>
          )}
        </>
      )}
    </main>
  );
}
