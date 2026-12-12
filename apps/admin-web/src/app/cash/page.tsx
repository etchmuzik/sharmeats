'use client';

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { cashEntryKey, pendingCashEntry, saveCashEntry, type CashReason } from '@/lib/cashEntry';
import { toCsv } from '@/lib/csv';
import type { DriverCashBalance } from '@/lib/types';
import { SignOutButton } from '../SignOutButton';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';

type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'ready'; displayName: string; operatorId: string };

const money = (egp: number | null) => `${(egp ?? 0).toLocaleString('en-US')} EGP`;

export default function CashPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [balances, setRows] = useState<DriverCashBalance[]>([]);
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('all');
  const [snapshot, setSnapshot] = useState<'loading' | 'failed' | Date>('loading');
  const generation = useRef(0);
  useEffect(() => { setSearch(new URLSearchParams(window.location.search).get('driver') ?? ''); }, []);
  const term = search.trim().toLowerCase();
  const rows = balances.filter(row => {
    if (term && row.driver_id !== term && !row.driver_name?.toLowerCase().includes(term)) return false;
    if (scope === 'positive') return (row.balance_egp ?? 0) > 0;
    if (scope === 'negative') return (row.balance_egp ?? 0) < 0;
    return true;
  });

  const loadRows = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const token = ++generation.current;
    setSnapshot('loading');
    // Biggest cash-on-hand first — that's the reconciliation priority.
    const { data, error } = await supabase
      .from('driver_cash_balance')
      .select('*')
      .order('balance_egp', { ascending: false });
    if (generation.current !== token) return;
    if (error) {
      setSnapshot('failed');
      toast(safeDisplayError(error, { fallback: 'Could not load cash collections. Please try again.' }), 'error');
      return;
    }
    setSnapshot(new Date());
    setRows((data ?? []) as DriverCashBalance[]);
  }, [toast]);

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
      if (!cancelled) setPhase({ state: 'ready', operatorId: session.user.id, displayName: me?.display_name ?? 'Admin' });
    })();
    return () => {
      cancelled = true;
    };
  }, [router, loadRows]);

  const [submitting, setSubmitting] = useState(false);

  const recordCash = async (row: DriverCashBalance, reason: CashReason) => {
    const driverId = row.driver_id;
    if (!(snapshot instanceof Date) || !driverId || phase.state !== 'ready') return;
    const key = cashEntryKey(phase.operatorId, driverId, reason);
    const label = reason === 'hand_in' ? 'hand-in' : 'adjustment';
    const driver = row.driver_name ?? 'driver';
    try {
      await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        let entry = pendingCashEntry(localStorage, key);
        if (entry) {
          if (!window.confirm(`Retry the unconfirmed ${money(entry.amount)} ${label} for ${driver}?`)) return;
        } else {
          const prompt = reason === 'hand_in'
            ? `Hand-in amount from ${driver} (EGP)?`
            : `Signed adjustment for ${driver} (EGP, may be negative)?`;
          const raw = window.prompt(prompt);
          if (raw === null) return;
          const amount = Number(raw);
          if (!Number.isSafeInteger(amount) || amount === 0 || (reason === 'hand_in' && amount < 0)) {
            toast(reason === 'hand_in' ? 'Enter a positive whole EGP amount.' : 'Enter a non-zero whole EGP amount.', 'error');
            return;
          }
          entry = saveCashEntry(localStorage, key, amount);
        }
        setSubmitting(true);
        const { data, error } = await createSupabaseBrowserClient().rpc('record_cash_entry_once', {
          p_request_id: entry.id, p_driver_id: driverId, p_amount_egp: entry.amount, p_reason: reason,
        });
        if (error) {
          // A server rejection is definitive. A transport error may follow a committed write.
          if (/^(22|23)/.test(error.code) || error.code === '42501') {
            localStorage.removeItem(key);
          }
          toast(safeDisplayError(error, { fallback: 'Cash entry unconfirmed. Retry the same entry.' }), 'error');
          return;
        }
        localStorage.removeItem(key);
        toast(`Cash ${label} confirmed · balance after entry ${money(data as number)}`, 'success');
        await loadRows();
      });
    } catch {
      toast('Cash entry unconfirmed. Check the connection and retry in this browser.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const exportCsv = () => {
    if (rows.length === 0) {
      toast('No balances to export', 'error');
      return;
    }
    const header = [
      'driver',
      'balance_egp',
      'lifetime_collected_egp',
      'lifetime_handed_in_egp',
      'last_handin_at',
    ];
    const body = rows.map((r) => [
      r.driver_name ?? '',
      r.balance_egp ?? 0,
      r.lifetime_collected_egp ?? 0,
      r.lifetime_handed_in_egp ?? 0,
      r.last_handin_at ?? '',
    ]);
    const csv = toCsv(header, body);
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sharmeats-driver-cash-${stamp}.csv`;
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
          <p className="mt-2 text-ink2">Driver cash reconciliation requires an admin account.</p>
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

  const totalOutstanding = rows.reduce((s, r) => s + Math.max(0, r.balance_egp ?? 0), 0);
  const negative = rows.reduce((s, r) => s + Math.min(0, r.balance_egp ?? 0), 0);
  const holdingCount = rows.filter((r) => (r.balance_egp ?? 0) > 0).length;

  return (
    <main className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white/90 px-6 py-4 backdrop-blur">
        <div>
          <div className="text-lg font-extrabold">
            Cash
          </div>
          <div className="text-xs text-ink3">Driver cash reconciliation · {phase.displayName}</div>
        </div>
      </header>

      <div className="mx-auto max-w-5xl space-y-6 p-6">
        {/* Controls */}
        <section className="flex flex-wrap items-center gap-4 rounded-2xl border border-line bg-white p-5">
          <div className="text-sm text-ink2">
            Cash currently held by drivers, biggest first. Record a hand-in when a driver returns collected COD cash.
          </div>
          <input type="search" placeholder="Driver name or ID" aria-label="Driver name or ID" value={search}
            onChange={e => setSearch(e.target.value)} className="max-w-full rounded-lg border border-line p-2" />
          <select aria-label="Cash balance" className="rounded-lg border border-line p-2" value={scope} onChange={e => setScope(e.target.value)}>
            <option value="all">All balances</option>
            <option value="positive">Holding cash</option>
            <option value="negative">Negative balances</option>
          </select>
          <div className="flex flex-wrap gap-3">
            <button
              onClick={loadRows}
              className="rounded-lg border border-line px-4 py-2.5 text-sm font-semibold hover:border-accent"
            >
              Refresh
            </button>
            <button
              onClick={exportCsv}
              disabled={rows.length === 0 || !(snapshot instanceof Date)}
              className="rounded-lg border border-line px-4 py-2.5 text-sm font-semibold hover:border-accent disabled:opacity-50"
            >
              Export shown rows
            </button>
          </div>
        </section>

        <p role="status" className="text-sm">{snapshot === 'failed' ? 'Could not verify balances. Refresh before recording cash.' :
          snapshot === 'loading' ? 'Checking balances…' :
            `Showing ${rows.length} of ${balances.length} drivers · Updated ${snapshot.toLocaleTimeString('en-GB', { timeZone:'Africa/Cairo' })} Cairo`}</p>
        {snapshot instanceof Date && <>
        {/* Totals */}
        {rows.length > 0 && (
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Drivers</div>
              <div className="text-2xl font-extrabold">{rows.length}</div>
            </div>
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Holding cash now</div>
              <div className="text-2xl font-extrabold">{holdingCount}</div>
            </div>
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Cash held · positive balances</div>
              <div className={'text-2xl font-extrabold ' + (totalOutstanding > 0 ? 'text-accent' : '')}>
                {money(totalOutstanding)}
              </div>
            </div>
            <div className="rounded-2xl border border-line bg-white p-4">
              <div className="text-xs text-ink3">Negative balances</div>
              <div className="text-2xl font-extrabold">{money(negative)}</div>
            </div>
          </section>
        )}

        {/* Balance list */}
        {rows.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-line bg-white p-10 text-center text-ink3">
            {balances.length ? 'No matching drivers.' : 'No driver cash activity yet.'}
          </div>
        ) : (
          <div className="overflow-x-auto rounded-2xl border border-line bg-white">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg text-left text-xs uppercase text-ink3">
                <tr>
                  <th className="px-4 py-3">Driver</th>
                  <th className="px-4 py-3 text-right">Balance (cash held)</th>
                  <th className="px-4 py-3 text-right">Lifetime collected</th>
                  <th className="px-4 py-3 text-right">Lifetime handed in</th>
                  <th className="px-4 py-3">Last hand-in (Cairo)</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const balance = r.balance_egp ?? 0;
                  return (
                    <tr key={r.driver_id ?? r.driver_name} className="border-b border-line last:border-0">
                      <td className="px-4 py-3 font-semibold">{r.driver_name ?? 'Unknown'}</td>
                      <td
                        className={
                          'px-4 py-3 text-right font-bold ' +
                          (balance > 0 ? 'text-accent' : balance < 0 ? 'text-red-600' : '')
                        }
                      >
                        {money(balance)}
                      </td>
                      <td className="px-4 py-3 text-right">{money(r.lifetime_collected_egp)}</td>
                      <td className="px-4 py-3 text-right">{money(r.lifetime_handed_in_egp)}</td>
                      <td className="px-4 py-3 text-xs text-ink3">
                        {r.last_handin_at ? new Date(r.last_handin_at).toLocaleString('en-GB', { timeZone: 'Africa/Cairo' }) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex justify-end gap-2">
                          <button
                            onClick={() => recordCash(r, 'hand_in')}
                            disabled={!r.driver_id || submitting}
                            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
                          >
                            Record hand-in
                          </button>
                          <button
                            onClick={() => recordCash(r, 'adjustment')}
                            disabled={!r.driver_id || submitting}
                            className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold hover:border-accent hover:text-accent disabled:opacity-50"
                          >
                            Adjust
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        </>}
      </div>
    </main>
  );
}
