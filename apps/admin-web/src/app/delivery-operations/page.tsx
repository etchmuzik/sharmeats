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
import './delivery.css';

const pageSize = 25;
type Access = { canManage: boolean; canDispatch: boolean } | 'pending' | 'denied';
type Result = { key: string; report: DeliveryReport; deliveries: Delivery[]; updated: Date };
export default function DeliveryOperationsPage() {
  const router = useRouter();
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
      <main className="delivery-page" aria-busy="true">
        Loading delivery operations…
      </main>
    );
  if (access === 'denied')
    return (
      <main className="delivery-page">
        <h1>Staff access required</h1>
        <p>Sign in with an authorized operations account.</p>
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
    <main className="delivery-page">
      <header>
        <div>
          <h1>Delivery operations</h1>
          <p>Reporting timezone · Africa/Cairo</p>
        </div>
        <div className="delivery-actions">
          {access.canDispatch && <Link href="/#delivery-notifications">Delivery notifications</Link>}
          <button type="button" onClick={refresh}>
            Refresh
          </button>
        </div>
      </header>
      <div className="delivery-filters">
        <label>
          From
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
          Through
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
          Group orders by
          <select
            aria-label="Group orders by"
            value={grain}
            onChange={(e) => {
              setPage(0);
              setGrain(e.target.value as Grain);
            }}
          >
            <option value="hour">Hour</option>
            <option value="day">Day</option>
            <option value="week">Week</option>
            <option value="month">Month</option>
          </select>
        </label>
        <label>
          Delivery company
          <select
            aria-label="Delivery company"
            value={company}
            onChange={(e) => {
              setPage(0);
              setCompany(e.target.value);
            }}
          >
            <option value="">All companies</option>
            <option value={UNASSIGNED}>Unassigned company</option>
            {result?.report.company_options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Driver
          <select
            aria-label="Driver"
            value={driver}
            onChange={(e) => {
              setPage(0);
              setDriver(e.target.value);
            }}
          >
            <option value="">All drivers</option>
            <option value={UNASSIGNED}>Unassigned driver</option>
            {result?.report.driver_options.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!period ? (
        <p role="alert">Choose a valid date range of up to {grain === 'hour' ? 31 : 366} days.</p>
      ) : error?.key === key ? (
        <p role="alert">{error.message}</p>
      ) : !visible || !totals ? (
        <p role="status">Loading report…</p>
      ) : (
        <>
          <div className="delivery-kpis">
            {(Object.keys(totals) as (keyof typeof totals)[]).map((label) => (
              <section key={label}>
                <h2>{label}</h2>
                <strong>{totals[label].toLocaleString('en-GB')}</strong>
              </section>
            ))}
          </div>
          <p className="delivery-updated">
            Updated {visible.updated.toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo' })} Cairo ·
            Refreshes every minute
          </p>
          {visible.report.undated_terminal_orders > 0 && (
            <p>
              {visible.report.undated_terminal_orders} orders placed in this period have no recorded terminal
              time and cannot be assigned to a completion or cancellation period.
            </p>
          )}
          <ReportTables report={visible.report} admin={access.canManage} grain={grain} />
          <CompletedDeliveries rows={visible.deliveries.slice(0, pageSize)} />
          {(page > 0 || visible.deliveries.length > pageSize) && (
            <nav aria-label="Completed delivery pages">
              <button disabled={!page} onClick={() => setPage((p) => p - 1)}>
                Previous
              </button>{' '}
              Page {page + 1}{' '}
              <button disabled={visible.deliveries.length <= pageSize} onClick={() => setPage((p) => p + 1)}>
                Next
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
