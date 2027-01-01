const amounts = [
  'food_sales_egp', 'receipt_cost_egp', 'food_margin_egp', 'customer_paid_egp',
  'driver_earnings_egp', 'tax_egp', 'contribution_egp', 'review_cost_egp',
] as const;
type Report = Record<typeof amounts[number] | 'completed_orders' | 'review_orders', number>;

// An incomplete response or missing permission must never read as zero cost.
export function purchaseReport(data: unknown): Report | null {
  if (!Array.isArray(data) || data.length !== 1 || !data[0]) return null;
  const row = data[0] as Report;
  for (const count of [row.completed_orders, row.review_orders]) {
    if (!Number.isSafeInteger(count) || count < 0) return null;
  }
  return amounts.every(field => Number.isFinite(row[field])) ? row : null;
}

const money = (amount: number) => amount.toLocaleString('en-US', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
}) + ' EGP';

export function PurchaseMargin({ report }: { report: Report | null }) {
  if (!report) {
    return <p role="alert" className="rounded-xl border border-line bg-white p-4 text-sm">
      Independent purchase totals are unavailable. Check admin verification and refresh.
    </p>;
  }
  if (!report.completed_orders && !report.review_orders) return null;
  return (
    <section className="rounded-2xl border border-line bg-white p-5">
      <h2 className="text-sm font-bold uppercase tracking-wide text-ink2">Independent purchases</h2>
      <p className="mt-1 text-xs text-ink2">
        Sharm Eats pays the store at pickup. These orders are excluded from restaurant statements and marketplace revenue.
      </p>
      {report.completed_orders > 0 && (
        <>
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div><div className="text-xs text-ink3">Food sales before discounts</div>
              <div className="text-xl font-extrabold">{money(report.food_sales_egp)}</div></div>
            <div><div className="text-xs text-ink3">Store receipts</div>
              <div className="text-xl font-extrabold">{money(report.receipt_cost_egp)}</div></div>
            <div><div className="text-xs text-ink3">Food sales less receipts</div>
              <div className="text-xl font-extrabold">{money(report.food_margin_egp)}</div></div>
            <div><div className="text-xs text-ink3">Contribution before overhead</div>
              <div className={'text-xl font-extrabold ' + (report.contribution_egp < 0 ? 'text-red-700' : 'text-accent')}>
                {money(report.contribution_egp)}
              </div></div>
          </div>
          <p className="mt-3 text-xs text-ink2">
            {report.completed_orders} verified deliveries · Customers paid {money(report.customer_paid_egp)} after discounts.
            Contribution deducts store receipts, rider earnings of {money(report.driver_earnings_egp)} and tax of {money(report.tax_egp)}.
          </p>
        </>
      )}
      {report.review_orders > 0 && (
        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          Orders awaiting review · {report.review_orders} · Recorded costs of {money(report.review_cost_egp)} are held outside the totals.
          Check pending deliveries, cancellations, refunds and missing receipts.
        </p>
      )}
    </section>
  );
}
