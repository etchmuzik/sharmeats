'use client';

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { lastSettlementWeek, completeWeek, outstanding } from '@/lib/settlement';
import { balances, balanceLabel } from './balances';
import { SettlementAction } from '@/components/SettlementAction';
import { toCsv } from '@/lib/csv';
import type { RestaurantSettlement } from '@/lib/types';
import { useToast } from '../Toast';
import { FinanceAccess, type FinanceOperator } from './FinanceAccess';
import { PurchaseMargin, purchaseReport } from './PurchaseMargin';
import { CustomerCredit } from './CustomerCredit';

interface Row extends RestaurantSettlement {
  restaurant_name: string;
}

/**
 * platform_revenue_report(date, date) — migration 126. The ONE correct blended
 * take-rate calculation: net revenue = third-party commission + own-brand food
 * revenue; own-brand commission_egp is an internal transfer and is never
 * summed. Blended and marketplace rates are BOTH shown — blended jumps once
 * own brands trade, and the investor-facing "marketplace take rate" is the
 * third-party number.
 */
interface RevenueReport {
  gmv_egp: number;
  third_party_gmv_egp: number;
  own_brand_gmv_egp: number;
  third_party_commission_egp: number;
  own_brand_revenue_egp: number;
  net_revenue_egp: number;
  blended_take_rate_pct: number | null;
  marketplace_take_rate_pct: number | null;
  third_party_orders: number;
  own_brand_orders: number;
}

const money = (egp: number) => `${egp.toLocaleString('en-US')} EGP`;

export default function FinancePage() {
  return <FinanceAccess>{operator => <FinanceWorkspace operator={operator} />}</FinanceAccess>;
}

function FinanceWorkspace({ operator }: { operator: FinanceOperator }) {
  const { toast } = useToast();
  const [{ start, end }, setPeriod] = useState(() => lastSettlementWeek());
  const [rows, setRows] = useState<Row[]>([]);
  const [stage, setStage] = useState('all');
  const [read, setRead] = useState<'loading' | 'failed' | 'ready'>('loading');
  const revision = useRef(0);
  const periodKey = start + '/' + end;
  const activePeriod = useRef(periodKey);
  const shown = rows.filter(row => stage === 'all' || row.status === stage);
  const [busy, setBusy] = useState(false);
  const [purchases, setPurchases] = useState<ReturnType<typeof purchaseReport> | undefined>();
  const [revenue, setRevenue] = useState<RevenueReport | null>(null);

  const loadRows = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    if (activePeriod.current !== periodKey) return;
    const request = ++revision.current;
    const current = () => request === revision.current && activePeriod.current === periodKey;
    setRows([]);
    setRead('loading');
    // Clear the revenue panel up front: a failed reload must never leave the
    // PREVIOUS period's numbers rendered under the new period's header.
    setRevenue(null);
    setPurchases(undefined);
    // Statements for the selected period, joined to restaurant name.
    const { data, error } = await supabase
      .from('restaurant_settlements')
      .select('*, restaurants(name)')
      .eq('period_start', start)
      .eq('period_end', end)
      .order('net_payable_egp', { ascending: false });
    if (!current()) return;
    if (error) {
      setRead('failed');
      toast(safeDisplayError(error, { fallback: 'Could not load settlements. Please try again.' }), 'error');
      return;
    }
    const mapped = (data ?? []).map((r) => {
      const rec = r as RestaurantSettlement & { restaurants: { name: string } | null };
      return { ...rec, restaurant_name: rec.restaurants?.name ?? 'Unknown' };
    });
    setRead('ready');
    setRows(mapped);

    // Independent purchases reconcile against counter receipts separately.
    const period = { p_period_start: start, p_period_end: end };
    const [{ data: rev, error: revErr }, purchase] = await Promise.all([
      supabase.rpc('platform_revenue_report', period),
      supabase.rpc('independent_purchase_report', period),
    ]);
    if (!current()) return;
    setPurchases(purchase.error ? null : purchaseReport(purchase.data));
    if (revErr) {
      // Only "the function does not exist" means the migration hasn't been
      // applied yet (web deploys independently of the DB) — hide the panel
      // quietly for that case alone. Anything else is a REAL failure and must
      // surface, or a transient error post-126 silently hides revenue.
      const missing =
        revErr.code === 'PGRST202' || /could not find the function/i.test(revErr.message);
      if (!missing) toast(safeDisplayError(revErr, { fallback: 'Revenue report failed. Please try again.' }), 'error');
      return;
    }
    const report = (Array.isArray(rev) ? rev[0] : rev) as RevenueReport | undefined;
    setRevenue(report ?? null);
  }, [start, end, toast, periodKey]);

  useEffect(() => { void loadRows(); }, [loadRows]);

  const changePeriod = (next: { start: string; end: string }) => {
    if (next.start === start && next.end === end) return;
    setRead('loading');
    setRows([]);
    setRevenue(null);
    setPurchases(undefined);
    activePeriod.current = next.start + '/' + next.end;
    setStage('all');
    setPeriod(next);
  };

  const generate = async () => {
    setBusy(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error } = await supabase.rpc('generate_settlements', {
        p_period_start: start,
        p_period_end: end,
      });
      if (error) throw error;
      toast(`Generated ${data ?? 0} statement(s) for ${start} → ${end}`, 'success');
      await loadRows();
    } catch (e) {
      toast(safeDisplayError(e, { fallback: 'Could not generate settlements. Please try again.' }), 'error');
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
      'restaurant',
      'period_start',
      'period_end',
      'order_count',
      'gross_sales_egp',
      'commission_egp',
      'card_sales_egp',
      'driver_cod_sales_egp',
      'self_cod_sales_egp',
      'accounting_version',
      'review_required',
      'paid_amount_egp',
      'remaining_signed_egp',
      'balance_status',
      'net_payable_egp',
      'status',
      'paid_reference',
    ];
    const body = rows.map((r) => [
      r.restaurant_name,
      r.period_start,
      r.period_end,
      r.order_count,
      r.gross_sales_egp,
      r.commission_egp,
      r.card_sales_egp,
      r.driver_cod_sales_egp,
      r.self_cod_sales_egp,
      r.accounting_version,
      r.review_required,
      r.paid_amount_egp,
      outstanding(r),
      balanceLabel(r),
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
    a.download = `sharmeats-settlements-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const approved = balances(rows.filter(row => row.status === 'finalized'));
  const totalCommission = rows.reduce((s, r) => s + r.commission_egp, 0);

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <div className="text-lg font-extrabold">
            Finance
          </div>
          <div className="text-xs text-ink3">Restaurant settlements · {operator.displayName}</div>
        </div>
        <Link href="/sponsored" className="py-3 text-sm font-semibold text-ink underline">
          Sponsorship receipts
        </Link>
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
            {busy ? 'Generating…' : 'Generate statements'}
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
            Export all statements
          </button>
        </section>

        {/* Totals */}
        {rows.length > 0 && (
          <section className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Statements</div>
              <div className="text-2xl font-extrabold">{rows.length}</div>
            </div>
            <div className="rounded-2xl border border-line bg-white p-4">
              {/* Third-party only by design: own brands never get a settlement
                  row (mig 126), so this is marketplace commission — the full
                  order revenue picture is the Order revenue panel below. */}
              <div className="text-xs text-ink3">Third-party commission</div>
              <div className="text-2xl font-extrabold text-accent">{money(totalCommission)}</div>
            </div>
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Approved to pay</div>
              <div className="text-2xl font-extrabold">{money(approved.pay)}</div>
              <div className="text-sm">To collect · {money(approved.collect)}</div>
              {approved.held > 0 && <div className="text-sm text-amber-800">Held for review · {approved.held}</div>}
            </div>
          </section>
        )}

        {/* Platform revenue (mig 126) — the one correct blended-take view.
            Own-brand revenue appears ONLY here: own brands are excluded from
            settlement so a self-payout can never be drafted. */}
        {revenue && revenue.gmv_egp > 0 && (
          <section className="rounded-2xl border border-line bg-white p-5">
            <div className="mb-3 flex items-baseline justify-between">
              <h2 className="text-sm font-bold uppercase tracking-wide text-ink2">
                Marketplace and own-brand revenue
              </h2>
              <span className="text-xs text-ink3">
                delivered orders · {start} → {end}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
              <div>
                <div className="text-xs text-ink3">Net order revenue</div>
                <div className="text-2xl font-extrabold text-accent">{money(revenue.net_revenue_egp)}</div>
                <div className="text-[11px] text-ink3">
                  commission {money(revenue.third_party_commission_egp)} + own-brand{' '}
                  {money(revenue.own_brand_revenue_egp)}
                </div>
              </div>
              <div>
                <div className="text-xs text-ink3">GMV</div>
                <div className="text-2xl font-extrabold">{money(revenue.gmv_egp)}</div>
                <div className="text-[11px] text-ink3">
                  {revenue.third_party_orders} marketplace · {revenue.own_brand_orders} own-brand orders
                </div>
              </div>
              <div>
                <div className="text-xs text-ink3">Marketplace take rate</div>
                <div className="text-2xl font-extrabold">
                  {revenue.marketplace_take_rate_pct != null ? `${revenue.marketplace_take_rate_pct}%` : '—'}
                </div>
                <div className="text-[11px] text-ink3">third-party commission ÷ third-party GMV</div>
              </div>
              <div>
                <div className="text-xs text-ink3">Blended take rate</div>
                <div className="text-2xl font-extrabold">
                  {revenue.blended_take_rate_pct != null ? `${revenue.blended_take_rate_pct}%` : '—'}
                </div>
                {/* Not a margin: own-brand revenue carries food, labour and rent
                    costs that commission does not. Quote the marketplace rate
                    to investors; this one only with the kitchen cost base. */}
                <div className="text-[11px] text-ink3">revenue ÷ GMV — not a margin</div>
              </div>
            </div>
          </section>
        )}

        {purchases !== undefined && <PurchaseMargin report={purchases} />}

        <CustomerCredit operatorId={operator.operatorId} />

        {/* Statement list */}
        {rows.length > 0 && <div className="flex flex-wrap gap-2" role="group" aria-label="Statement status">
          {(['all', 'draft', 'finalized', 'paid'] as const).map(status => {
            const subset = rows.filter(row => status === 'all' || row.status === status);
            const due = balances(subset);
            return <button key={status} aria-pressed={stage === status} onClick={() => setStage(status)}
              className="rounded-xl border border-line bg-white p-3 text-start aria-pressed:bg-ink aria-pressed:text-white">
              <span className="block text-sm">{status === 'finalized' ? 'Approved, balance due' : status === 'draft' ? 'Draft' : status === 'paid' ? 'Paid' : 'All statements'} · {subset.length}</span>
              <strong className="block">To pay · {money(due.pay)}</strong>
              <span className="block">To collect · {money(due.collect)}</span>
              {due.held > 0 && <span className="block text-xs">Held for review · {due.held}</span>}
            </button>;
          })}
        </div>}
        {read !== 'ready' ? <p role="status">{read === 'loading' ? 'Checking statements…' : 'Could not verify statements. Refresh to try again.'}</p> :
          shown.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">
            {rows.length ? 'No statements in this status.' : 'No statements for this period yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg text-left text-xs uppercase text-ink3">
                <tr>
                  <th className="px-4 py-3">Restaurant</th>
                  <th className="px-4 py-3 text-right">Orders</th>
                  <th className="px-4 py-3 text-right">Sales and cash custody</th>
                  <th className="px-4 py-3 text-right">Commission</th>
                  <th className="px-4 py-3 text-right">Remaining balance</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 font-semibold">{r.restaurant_name}</td>
                    <td className="px-4 py-3 text-right">{r.order_count}</td>
                    <td className="px-4 py-3 text-right">{money(r.gross_sales_egp)}
                      {r.accounting_version === 2 && <div className="text-xs text-ink2">Driver COD {money(r.driver_cod_sales_egp ?? 0)} · Venue COD {money(r.self_cod_sales_egp ?? 0)}</div>}
                    </td>
                    <td className="px-4 py-3 text-right text-accent">{money(r.commission_egp)}</td>
                    <td className="px-4 py-3 text-right font-bold">{balanceLabel(r)}
                      <div className="text-xs font-normal">Original net · {money(r.net_payable_egp)}</div></td>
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
                      <SettlementAction row={r} kind="merchant" refresh={loadRows} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </main>
  );
}
