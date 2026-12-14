'use client';

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { lastSettlementWeek, completeWeek, outstanding } from '@/lib/settlement';
import { SettlementAction } from '@/components/SettlementAction';
import { toCsv } from '@/lib/csv';
import type { DriverSettlement } from '@/lib/types';
import { SignOutButton } from '../SignOutButton';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string };

interface Row extends DriverSettlement {
  driver_name: string;
}

const money = (egp: number) => `${egp.toLocaleString('en-US')} EGP`;

export default function DriverFinancePage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [{ start, end }, setPeriod] = useState(() => lastSettlementWeek());
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);

  const revision = useRef(0);
  const [read, setRead] = useState<'loading' | 'ready' | 'failed'>('loading');
  const key = start + '/' + end;
  const selected = useRef(key);
  const changePeriod = (next: { start: string; end: string }) => {
    const nextKey = next.start + '/' + next.end;
    if (selected.current === nextKey) return;
    selected.current = nextKey;
    setRows([]);
    setRead('loading');
    setPeriod(next);
  };
  const loadRows = useCallback(async () => {
    if (selected.current !== key) return;
    const request = ++revision.current;
    setRead('loading');
    setRows([]);
    const supabase = createSupabaseBrowserClient();
    // Statements for the selected period, joined to driver name.
    const { data, error } = await supabase
      .from('driver_settlements')
      .select('*, drivers(name)')
      .eq('period_start', start)
      .eq('period_end', end)
      .order('net_payable_egp', { ascending: false });
    if (selected.current !== key || request !== revision.current) return;
    if (error) {
      setRead('failed');
      toast(safeDisplayError(error, { fallback: 'Could not load driver statements. Please try again.' }), 'error');
      return;
    }
    const mapped = (data ?? []).map((r) => {
      const rec = r as DriverSettlement & { drivers: { name: string } | null };
      return { ...rec, driver_name: rec.drivers?.name ?? 'Unknown' };
    });
    setRead('ready');
    setRows(mapped);
  }, [start, end, key, toast]);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    let cancelled = false;
    (async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) {
        router.replace('/login');
        return;
      }
      const { data: me } = await supabase.from('users').select('role, display_name').eq('id', session.user.id).single();
      if ((me?.role as string | undefined) !== 'admin') {
        if (!cancelled) setPhase({ state: 'unauthorized' });
        return;
      }
      await loadRows();
      if (!cancelled) setPhase({ state: 'ready', displayName: me?.display_name ?? 'Admin' });
    })();
    return () => {
      cancelled = true;
    };
  }, [router, loadRows]);

  const generate = async () => {
    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.rpc('generate_driver_settlements', {
        p_period_start: start,
        p_period_end: end,
      });
      if (error) throw error;
      toast(`Generated ${data ?? 0} driver statement(s) for ${start} → ${end}`, 'success');
      await loadRows();
    } catch (e) {
      toast(safeDisplayError(e, { fallback: 'Could not generate driver statements. Please try again.' }), 'error');
    } finally {
      setBusy(false);
    }
  };

  // This export is a statement register. Record each real transfer separately.
  const exportCsv = () => {
    if (rows.length === 0) {
      toast('No statements to export', 'error');
      return;
    }
    const header = [
      'driver',
      'period_start',
      'period_end',
      'delivery_count',
      'gross_earnings_egp',
      'cod_collected_egp',
      'opening_cash_egp',
      'handed_in_egp',
      'cash_refunded_egp',
      'cash_adjusted_egp',
      'closing_cash_egp',
      'accounting_version',
      'review_required',
      'paid_amount_egp',
      'remaining_signed_egp',
      'net_payable_egp',
      'status',
      'paid_reference',
    ];
    const body = rows.map((r) => [
      r.driver_name,
      r.period_start,
      r.period_end,
      r.delivery_count,
      r.gross_earnings_egp,
      r.cod_collected_egp,
      r.opening_cash_egp,
      r.handed_in_egp,
      r.cash_refunded_egp,
      r.cash_adjusted_egp,
      r.closing_cash_egp,
      r.accounting_version,
      r.review_required,
      r.paid_amount_egp,
      outstanding(r),
      r.net_payable_egp,
      r.status,
      r.paid_reference ?? '',
    ]);
    const csv = toCsv(header, body);
    const stamp = start || new Date().toISOString().slice(0, 10);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sharmeats-driver-settlements-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (phase.state === 'loading') {
    return (
      <main className="min-h-screen bg-bg">
        <header className="flex items-center justify-between border-b border-line bg-white px-6 py-4">
          <Skeleton className="h-5 w-40" />
        </header>
        <div className="mx-auto max-w-5xl space-y-3 p-6">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      </main>
    );
  }

  if (phase.state === 'unauthorized') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-bg px-4 text-center">
        <div className="max-w-md">
          <h1 className="text-xl font-bold">Admin only</h1>
          <p className="mt-2 text-ink2">Driver payouts require an admin account.</p>
          <div className="mt-6 flex justify-center gap-3">
            <Link href="/" className="rounded-lg border border-line px-4 py-2 text-sm font-semibold">
              Back to dispatch
            </Link>
            <SignOutButton />
          </div>
        </div>
      </main>
    );
  }

  const totalPayable = rows.reduce((s, r) => s + (r.status === 'finalized' ? Math.max(0, outstanding(r) ?? 0) : 0), 0);
  const totalCod = rows.reduce((s, r) => s + r.cod_collected_egp, 0);
  const owingCount = rows.filter((r) => (r.closing_cash_egp ?? 0) > 0).length;

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <div className="text-lg font-extrabold">
            Driver payouts
          </div>
          <div className="text-xs text-ink3">Driver settlements · {phase.displayName}</div>
        </div>
      </header>

      <div className="mx-auto max-w-5xl space-y-6 p-6">
        <p className="text-sm text-ink2">Sunday through Saturday in Cairo. Generate drafts only for completed weeks starting 13 December 2026 or later. Review earlier statements without changing them.</p>
        <section className="flex flex-wrap items-end gap-4 rounded-2xl border border-line bg-white p-5">
          <label className="text-sm font-semibold">
            <span className="mb-1 block text-ink2">Period start (Sun)</span>
            <input
              type="date"
              value={start}
              onChange={(e) => changePeriod({ start: e.target.value, end })}
              className="rounded-lg border border-line px-3 py-2"
            />
          </label>
          <label className="text-sm font-semibold">
            <span className="mb-1 block text-ink2">Period end (Sat)</span>
            <input
              type="date"
              value={end}
              onChange={(e) => changePeriod({ start, end: e.target.value })}
              className="rounded-lg border border-line px-3 py-2"
            />
          </label>
          <button
            onClick={generate}
            disabled={busy || !completeWeek(start, end)}
            className="rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50"
          >
            {busy ? 'Generating…' : 'Generate driver statements'}
          </button>
          <button
            onClick={loadRows}
            className="rounded-lg border border-line px-4 py-2.5 text-sm font-semibold hover:border-accent"
          >
            Refresh
          </button>
          <button
            onClick={exportCsv}
            disabled={rows.length === 0}
            className="rounded-lg border border-line px-4 py-2.5 text-sm font-semibold hover:border-accent disabled:opacity-50"
          >
            Export CSV
          </button>
        </section>

        <p className="text-sm text-ink2">Cash held is tracked separately from earnings. A hand-in reduces the driver’s cash balance once. <Link className="underline" href="/cash">Reconcile cash</Link></p>
        {rows.length > 0 && (
          <section className="grid grid-cols-3 gap-4">
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Statements</div>
              <div className="text-2xl font-extrabold">{rows.length}</div>
              {owingCount > 0 && (
                <div className="mt-1 text-xs font-semibold text-red-600">{owingCount} holding cash at week end</div>
              )}
            </div>
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Total COD collected</div>
              <div className="text-2xl font-extrabold">{money(totalCod)}</div>
            </div>
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Approved to pay</div>
              <div className={'text-2xl font-extrabold ' + (totalPayable < 0 ? 'text-red-600' : '')}>
                {money(totalPayable)}
              </div>
            </div>
          </section>
        )}

        {/* Statement list */}
        {read !== 'ready' ? <p role="status">{read === 'loading' ? 'Checking statements…' : 'Could not verify statements. Refresh to try again.'}</p> : rows.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">
            No driver statements for this period yet. Set the dates and press “Generate driver statements”.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg text-left text-xs uppercase text-ink3">
                <tr>
                  <th className="px-4 py-3">Driver</th>
                  <th className="px-4 py-3 text-right">Deliveries</th>
                  <th className="px-4 py-3 text-right">Gross earnings</th>
                  <th className="px-4 py-3 text-right">Cash custody</th>
                  <th className="px-4 py-3 text-right">Earnings payable</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const owes = r.net_payable_egp < 0;
                  return (
                    <tr key={r.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3 font-semibold">{r.driver_name}</td>
                      <td className="px-4 py-3 text-right">{r.delivery_count}</td>
                      <td className="px-4 py-3 text-right">{money(r.gross_earnings_egp)}</td>
                      <td className="min-w-56 px-4 py-3 text-right text-xs">
                        {r.accounting_version === 2 ? <>
                          <div>Opening {money(r.opening_cash_egp ?? 0)} · Collected {money(r.cod_collected_egp)}</div>
                          <div>Returned {money(r.handed_in_egp ?? 0)} · Refunds {money(r.cash_refunded_egp ?? 0)}</div>
                          <div>Adjustments {money(r.cash_adjusted_egp ?? 0)}</div>
                          <strong>Closing {money(r.closing_cash_egp ?? 0)}</strong>
                        </> : 'Historical statement'}
                      </td>
                      <td className={'px-4 py-3 text-right font-bold ' + (owes ? 'text-red-600' : '')}>
                        {money(r.net_payable_egp)}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={
                            'rounded-full px-2.5 py-1 text-xs font-bold ' +
                            (r.status === 'paid'
                              ? 'bg-green-100 text-green-700'
                              : r.status === 'finalized'
                                ? 'bg-amber-100 text-amber-700'
                                : 'bg-gray-100 text-gray-600')
                          }
                        >
                          {r.status}
                        </span>
                        {r.paid_amount_egp != null && r.paid_amount_egp > 0 && <div className="text-xs">Recorded {money(r.paid_amount_egp)}</div>}
                      {r.paid_reference && <span className="ml-2 text-xs text-ink3">{r.paid_reference}</span>}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <SettlementAction row={r} kind="driver" refresh={loadRows} />
                    </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}
