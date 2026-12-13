'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { safeDisplayError } from '@/lib/displayError';
import { toCsv } from '@/lib/csv';
import { useToast } from '../Toast';
import { Skeleton } from '../Skeleton';

// Existing contracts are reviewed here. Only agreements explicitly recorded
// before first publication transition automatically under migration 298.
type Phase =
  | { state: 'loading' }
  | { state: 'unauthorized' }
  | { state: 'error' }
  | { state: 'ready'; displayName: string };

type Status = 'expired' | 'expiring_soon' | 'active' | 'no_expiry_set' | 'standard';

interface ReportRow {
  restaurant_id: string;
  name: string;
  zone: string;
  is_active: boolean;
  commission_pct: number;
  founding_rate_until: string | null;
  days_remaining: number | null;
  status: Status;
  delivered_orders: number;
  food_egp_30d: number;
  forgone_egp_30d: number;
}

const STANDARD_PCT = 15;

const STATUS_LABEL: Record<Status, string> = {
  expired: 'Expired',
  expiring_soon: 'Expiring soon',
  active: 'In window',
  no_expiry_set: 'No expiry set',
  standard: 'Standard rate',
};

// Tailwind classes per status — expired/expiring are the ones that need action.
const STATUS_CLASS: Record<Status, string> = {
  expired: 'border-red-500 text-red-700',
  expiring_soon: 'border-amber-500 text-amber-700',
  active: 'border-green-500 text-green-700',
  no_expiry_set: 'border-line text-ink2',
  standard: 'border-line text-ink2',
};

const money = (egp: number) => `${egp.toLocaleString('en-US')} EGP`;

function daysLabel(row: ReportRow): string {
  if (row.days_remaining === null) return '—';
  if (row.days_remaining < 0) return `${Math.abs(row.days_remaining)}d ago`;
  if (row.days_remaining === 0) return 'today';
  return `in ${row.days_remaining}d`;
}

export default function FoundingRatesPage() {
  const router = useRouter();
  const { toast } = useToast();
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [scheduled, setScheduled] = useState(new Set<string>());

  const loadRows = useCallback(async () => {
    const supabase = createSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('founding_rate_report');
    if (error) {
      toast(safeDisplayError(error, { fallback: 'Could not load founding rates. Please try again.' }), 'error');
      return false;
    }
    const agreements = await supabase.rpc('admin_founding_recorded');
    if (agreements.error) {
      setPhase({ state: 'error' });
      return false;
    }
    setScheduled(new Set<string>(agreements.data ?? []));
    setRows((data as ReportRow[]) ?? []);
    return true;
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
      const { data: me, error } = await supabase
        .from('users')
        .select('role, display_name')
        .eq('id', session.user.id)
        .single();
      if (error) {
        if (!cancelled) setPhase({ state: 'error' });
        return;
      }
      if ((me?.role as string | undefined) !== 'admin') {
        if (!cancelled) setPhase({ state: 'unauthorized' });
        return;
      }
      if (!await loadRows()) { if (!cancelled) setPhase({ state: 'error' }); return; }
      if (!cancelled) setPhase({ state: 'ready', displayName: me?.display_name ?? 'Admin' });
    })();
    return () => {
      cancelled = true;
    };
  }, [router, loadRows]);

  function exportCsv() {
    const csv = toCsv(
      [
        'restaurant',
        'zone',
        'active',
        'commission_pct',
        'founding_rate_until',
        'days_remaining',
        'status',
        'delivered_orders',
        'food_egp_30d',
        'forgone_egp_30d',
      ],
      rows.map((r) => [
        r.name,
        r.zone,
        r.is_active ? 'yes' : 'no',
        r.commission_pct,
        r.founding_rate_until ?? '',
        r.days_remaining ?? '',
        r.status,
        r.delivered_orders,
        r.food_egp_30d,
        r.forgone_egp_30d,
      ]),
    );
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `founding-rates-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (phase.state === 'loading') return <Skeleton />;
  if (phase.state === 'unauthorized') {
    return (
      <main className="p-6">
        <p className="text-sm">Admin account required.</p>
        {/* The shell renders no nav for a role it does not recognise, so
            without this the page is a dead end with no way back. */}
        <Link href="/" className="mt-3 inline-block text-sm font-semibold underline">
          Back to dispatch
        </Link>
      </main>
    );
  }
  if (phase.state === 'error') {
    return (
      <main className="mx-auto max-w-lg p-6">
        <p className="text-sm">Could not load the report.</p>
        <button className="mt-3 rounded-lg border px-3 py-1 text-sm font-bold" onClick={() => location.reload()}>
          Retry
        </button>
      </main>
    );
  }

  const needsAction = rows.filter((r) => r.status === 'expired' || r.status === 'expiring_soon');
  const forgoneTotal = rows.reduce((sum, r) => sum + (r.forgone_egp_30d ?? 0), 0);
  const belowStandard = rows.filter((r) => r.commission_pct < STANDARD_PCT).length;

  return (
    <main className="mx-auto max-w-5xl p-6">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-2xl font-extrabold">Founding rates</h1>
      </div>

      <p className="mb-4 text-sm text-ink2">
        Only a written founding agreement recorded before publication starts the 12% rate for three months.
        The standard rate is 15%. Historical and loyalty discounts remain separate. <Link href="/onboarding" className="underline">Review applications</Link>
      </p>

      <div className="mb-4 flex flex-wrap gap-3">
        <div className="rounded-xl border px-4 py-3 text-sm">
          <div className="font-extrabold">{belowStandard}</div>
          <div className="text-ink2">below {STANDARD_PCT}%</div>
        </div>
        <div className="rounded-xl border px-4 py-3 text-sm">
          <div className="font-extrabold">{needsAction.length}</div>
          <div className="text-ink2">expired or expiring</div>
        </div>
        <div className="rounded-xl border px-4 py-3 text-sm">
          <div className="font-extrabold">{money(forgoneTotal)}</div>
          <div className="text-ink2">discount cost / 30d</div>
        </div>
        {rows.length > 0 && (
          <button className="rounded-xl border px-4 py-3 text-sm font-bold" onClick={exportCsv}>
            Export CSV
          </button>
        )}
      </div>

      {rows.length === 0 && (
        <p className="text-sm text-ink2">No discounts to review.</p>
      )}

      <ul className="flex flex-col gap-3">
        {rows.map((row) => (
          <li key={row.restaurant_id} className="rounded-xl border p-4 text-sm">
            <div className="flex items-center justify-between gap-3">
              <p className="font-extrabold">
                {row.name}
                {!row.is_active && <span className="ml-2 font-normal text-ink2">(inactive)</span>}
              </p>
              <span className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_CLASS[row.status]}`}>
                {STATUS_LABEL[row.status]}
              </span>
            </div>
            <p className="text-ink2">
              {row.zone} · <span className="font-bold">{row.commission_pct}%</span> commission ·{' '}
              {row.delivered_orders} delivered
            </p>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-full border px-2 py-0.5">
                ends: {row.founding_rate_until ?? 'not set'}
                {row.founding_rate_until && ` (${daysLabel(row)})`}
              </span>
              <span className="rounded-full border px-2 py-0.5">
                30d food: {money(row.food_egp_30d)}
              </span>
              <span className="rounded-full border px-2 py-0.5">
                discount cost: {money(row.forgone_egp_30d)}/30d
              </span>
            </div>

            <p className="mt-3 text-xs font-semibold">
              {scheduled.has(row.restaurant_id) ? 'Written founding agreement · scheduled return to standard'
                : 'Review the original agreement or loyalty tier. No automatic rate change.'}
            </p>
          </li>
        ))}
      </ul>
    </main>
  );
}
