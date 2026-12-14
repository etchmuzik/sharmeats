'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { UNASSIGNED } from '@/lib/deliveryOperations';
import { safeDisplayError } from '@/lib/displayError';

type Props = {
  start: string;
  end: string;
  companyId: string | null;
  driverId: string | null;
  refreshToken?: number;
};
const custodyColumns = [
  ['opening', 'Opening balance'],
  ['collected', 'COD collected'],
  ['handed_in', 'Hand-ins'],
  ['refunded', 'Cash refunds'],
  ['adjusted', 'Adjustments'],
  ['transferred', 'Company transfers'],
  ['closing', 'Closing cash'],
] as const;
const commercialColumns = [
  ['prepaid', 'Prepaid sales'],
  ['commission', 'Restaurant commission'],
  ['prepaid_refunded', 'Prepaid refunds'],
  ['earnings', 'Driver earnings'],
  ['merchant_due', 'Restaurant accrual'],
  ['merchant_receipt', 'Received from venues'],
  ['held_orders', 'Orders for review (count)'],
  ['driver_payout', 'Driver payouts'],
  ['merchant_payout', 'Merchant payouts'],
] as const;

type Metric = (typeof custodyColumns)[number][0] | (typeof commercialColumns)[number][0];
type Row = Record<Metric, number> & {
  company_id: string | null;
  company_name: string | null;
  driver_id: string | null;
  driver_name: string | null;
};
type Entry = {
  source_id: string;
  kind: string;
  occurred_at: string;
  amount_egp: number;
  order_id: string | null;
  order_code: string | null;
  order_status: string | null;
  order_total: number | null;
  driver_name: string | null;
  company_name: string | null;
  reference: string | null;
  refundable_now: number | null;
};
type Report = { total: Row; companies: Row[]; drivers: Row[]; entries: Entry[]; has_more: boolean };

const names: Record<string, string> = {
  cod_collected: 'COD collection',
  hand_in: 'Driver hand-in',
  cash_refund: 'Cash refund',
  company_transfer_in: 'Custody transferred in',
  company_transfer_out: 'Custody transferred out',
  adjustment: 'Adjustment',
  write_off: 'Write-off',
  prepaid_sale: 'Delivered prepaid sale',
  commission: 'Restaurant commission',
  prepaid_refunded: 'Prepaid refund',
  earnings: 'Driver earnings',
  merchant_due: 'Restaurant accrual',
  merchant_receipt: 'Received from venue',
  held_order: 'Order for review',
  driver_payout: 'Driver payout',
  merchant_payout: 'Merchant payout',
};
const amount = new Intl.NumberFormat('en-GB');
const cairo = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZoneName: 'shortOffset',
});
const button = 'rounded-lg border border-line px-3 py-2 text-sm font-semibold disabled:opacity-50';

function RefundRecord({ entry, onRecord }: { entry: Entry; onRecord: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const { error: problem } = await createSupabaseBrowserClient().rpc('record_driver_cash_refund', {
        p_order_id: entry.order_id,
        p_amount_egp: Number(data.get('amount')),
        p_receipt: String(data.get('receipt')).trim(),
      });
      if (problem) throw problem;
      setOpen(false);
      onRecord();
    } catch (cause) {
      setError(
        safeDisplayError(cause, {
          fallback: 'Could not record this refund. Check the receipt and remaining collected cash.',
          known: {
            EXCEEDS_DRIVER_CASH: 'The driver no longer holds enough cash. Check the hand-in ledger.',
            EXCEEDS_CASH_COLLECTED: 'The amount exceeds the remaining cash collected for this order.',
            CASH_REFUND_RECEIPT_MISMATCH:
              'This receipt already records a different amount. Check the original refund.',
          },
        }),
      );
    } finally {
      setBusy(false);
    }
  }
  if (entry.refundable_now == null) return <p>Refundable balance unavailable.</p>;
  if (entry.refundable_now <= 0) return <p>No cash currently available for a driver refund.</p>;
  if (!open)
    return (
      <div>
        <p>Remaining refundable cash today · {amount.format(entry.refundable_now)} EGP</p>
        <button type="button" className={button} onClick={() => setOpen(true)}>
          Record refund from this driver’s cash
        </button>
      </div>
    );
  return (
    <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={submit}>
      <label className="grid gap-1">
        Amount returned (EGP)
        <input
          className="rounded border border-line p-1"
          type="number"
          name="amount"
          min="1"
          max={entry.refundable_now}
          step="1"
          required
        />
      </label>
      <label className="grid gap-1">
        Physical refund receipt
        <input className="rounded border border-line p-1" name="receipt" maxLength={120} required />
      </label>
      <button type="submit" disabled={busy} className={button}>
        {busy ? 'Recording…' : 'Confirm driver returned cash'}
      </button>
      <button type="button" disabled={busy} className={button} onClick={() => setOpen(false)}>
        Cancel
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function BalanceTable({
  report,
  columns,
}: {
  report: Report;
  columns: readonly (readonly [Metric, string])[];
}) {
  function row(data: Row, label: string, key: string, subtotal: boolean) {
    return (
      <tr
        key={key}
        className={subtotal ? 'border-t border-line bg-bg font-semibold' : 'border-t border-line'}
      >
        <th scope="row" className="px-3 py-2 text-left">
          {label}
        </th>
        {columns.map(([field]) => (
          <td key={field} className="px-3 py-2 text-right tabular-nums">
            {data[field] == null ? '—' : amount.format(data[field])}
          </td>
        ))}
      </tr>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Amounts in Egyptian pounds by delivery company and driver</caption>
        <thead>
          <tr>
            <th scope="col" className="px-3 py-2 text-left">
              Company / driver
            </th>
            {columns.map(([field, label]) => (
              <th key={field} scope="col" className="px-3 py-2 text-right">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {row(report.total, 'Total in selection', 'total', true)}
          {report.companies.map((company) =>
            row(
              company,
              company.company_name ?? 'No delivery company',
              company.company_id ?? 'no-company',
              true,
            ),
          )}
        </tbody>
      </table>
      {report.drivers.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-sm font-semibold">Driver breakdown</summary>
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr>
                <th scope="col" className="px-3 py-2 text-left">
                  Driver · company
                </th>
                {columns.map(([field, label]) => (
                  <th key={field} scope="col" className="px-3 py-2 text-right">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.drivers.map((driver) =>
                row(
                  driver,
                  [driver.driver_name ?? 'No driver', driver.company_name ?? 'No delivery company'].join(
                    ' · ',
                  ),
                  [driver.company_id, driver.driver_id].join('/'),
                  false,
                ),
              )}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}

function CashReport({ start, end, companyId, driverId, refreshToken }: Props) {
  const [scope, setScope] = useState<'period' | 'opening'>('period');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ scope: string; offset: number; report: Report } | null>(null);
  const report = snapshot?.scope === scope && snapshot.offset === offset ? snapshot.report : null;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    async function load() {
      const { data, error: problem } = await createSupabaseBrowserClient()
        .rpc('delivery_cash_report', {
          p_start: start,
          p_end: end,
          p_company_id: companyId,
          p_driver_id: driverId,
          p_entries: scope,
          p_offset: offset,
        })
        .abortSignal(controller.signal);
      if (controller.signal.aborted) return;
      if (problem || !data)
        setError(safeDisplayError(problem, { fallback: 'Could not load the cash report.' }));
      else setSnapshot({ scope, offset, report: data as Report });
    }
    void load().catch((cause) => {
      if (!controller.signal.aborted)
        setError(safeDisplayError(cause, { fallback: 'Could not load the cash report.' }));
    });
    return () => controller.abort();
  }, [start, end, companyId, driverId, scope, offset, revision, refreshToken]);

  return (
    <section
      className="space-y-4 rounded-2xl border border-line bg-white p-5"
      id="cash-flow" aria-label="Delivery cash flow"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">Cash flow · EGP</h2>
        <Link href={driverId && driverId !== UNASSIGNED ? `/cash?driver=${encodeURIComponent(driverId)}` : '/cash'} className={button}>
          Record a hand-in or adjustment
        </Link>
      </div>
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {error ? (
        <div role="alert">
          {error}{' '}
          <button className={button} onClick={() => setRevision((v) => v + 1)}>
            Retry
          </button>
        </div>
      ) : !report ? (
        <p role="status">Loading cash movements…</p>
      ) : (
        <>
          <BalanceTable report={report} columns={custodyColumns} />
          <p className="text-xs text-ink2">
            Company transfers carry the driver’s existing cash when their company changes. Adjustments include
            write-offs.
          </p>
          <h3 className="font-semibold">Sales, commissions and bank payouts · EGP</h3>
          <BalanceTable report={report} columns={commercialColumns} />
          <p className="text-xs text-ink2">
            Sales and earnings accrue on delivery. Payouts and receipts reflect recorded transfers, including partial payments. Review held orders before finalizing a statement.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Source entries</h3>
            <label className="text-sm">
              Show{' '}
              <select
                value={scope}
                className="rounded-lg border border-line p-2"
                onChange={(e) => {
                  setOffset(0);
                  setScope(e.target.value as typeof scope);
                }}
              >
                <option value="period">Period movements</option>
                <option value="opening">Opening balance history</option>
              </select>
            </label>
          </div>
          {!report.entries.length && <p className="text-sm text-ink2">No entries in this selection.</p>}
          {report.entries.map((entry) => (
            <details
              key={entry.kind + entry.source_id + entry.occurred_at}
              className="border-t border-line py-2 text-sm"
            >
              <summary className="cursor-pointer">
                {cairo.format(new Date(entry.occurred_at))} · {names[entry.kind] ?? entry.kind} ·{' '}
                {entry.driver_name ?? entry.company_name ?? 'Platform'} ·{' '}
                <strong>{amount.format(entry.amount_egp)} EGP</strong>
              </summary>
              <div className="mt-2 grid gap-1 pl-4 text-ink2">
                <p>
                  {entry.kind.startsWith('company_transfer_') ? 'Membership change · driver ID' : 'Source ID'}{' '}
                  <code className="break-all">{entry.source_id}</code>
                </p>
                {entry.order_id && (
                  <p>
                    Order {entry.order_code} · {entry.order_status} ·{' '}
                    {entry.order_total == null
                      ? 'Order total unavailable'
                      : amount.format(entry.order_total) + ' EGP'}
                    <br />
                    <code className="break-all">{entry.order_id}</code>
                  </p>
                )}
                {entry.reference && <p>Reference · {entry.reference}</p>}
                {entry.kind === 'cod_collected' && entry.order_id && (
                  <RefundRecord
                    entry={entry}
                    onRecord={() => {
                      setNotice('Cash refund recorded.');
                      setRevision((v) => v + 1);
                    }}
                  />
                )}
              </div>
            </details>
          ))}
          {(offset > 0 || report.has_more) && (
            <nav aria-label="Cash entry pages" className="flex items-center gap-3">
              <button
                className={button}
                disabled={offset === 0}
                onClick={() => setOffset((v) => Math.max(0, v - 50))}
              >
                Previous
              </button>
              <span>Page {offset / 50 + 1}</span>
              <button className={button} disabled={!report.has_more} onClick={() => setOffset((v) => v + 50)}>
                Next
              </button>
            </nav>
          )}
        </>
      )}
    </section>
  );
}

export default function DeliveryCashFlow(props: Props) {
  return <CashReport key={[props.start, props.end, props.driverId, props.companyId].join('/')} {...props} />;
}
