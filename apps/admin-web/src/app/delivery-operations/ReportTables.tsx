import type { ReactNode } from 'react';
import { cairoTime, rate, type Delivery, type DeliveryReport, type Grain } from '@/lib/deliveryOperations';

export function ReportTable({
  title,
  headings,
  children,
  count,
  note,
}: {
  title: string;
  headings: string[];
  children: ReactNode;
  count: number;
  note?: string;
}) {
  return (
    <section className="delivery-section">
      <h2>{title}</h2>
      {note && <p>{note}</p>}
      {count ? (
        <div className="delivery-scroll" tabIndex={0} role="region" aria-label={title}>
          <table>
            <thead>
              <tr>
                {headings.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      ) : (
        <p>No matching records.</p>
      )}
    </section>
  );
}
const km = (n: number | null) =>
  n == null ? 'Unavailable' : Number(n).toLocaleString('en-GB', { maximumFractionDigits: 2 });
const countColumns = ['Placed', 'Completed', 'Cancelled'];
function knownDistance(d: {
  gps_km: number | null;
  estimated_km: number | null;
  missing_distance: number;
  completed: number;
}) {
  if (d.completed > 0 && d.completed === d.missing_distance) return 'Unavailable';
  return km((d.gps_km ?? 0) + (d.estimated_km ?? 0)) + (d.missing_distance ? ' (partial)' : '');
}
const distances = ['Known distance (km)', 'GPS km', 'Estimated km', 'Distance unavailable'];
export function ReportTables({
  report: r,
  admin,
  grain,
}: {
  report: DeliveryReport;
  admin: boolean;
  grain: Grain;
}) {
  return (
    <>
      <ReportTable
        title="Driver tracker"
        headings={[
          'Driver',
          'Company',
          'Status',
          'Current orders',
          'Last known location',
          'Last location received (Cairo)',
        ]}
        count={r.drivers.length}
      >
        {r.drivers.map((d) => (
          <tr key={d.id}>
            <th scope="row">{d.name}</th>
            <td>{d.company_name ?? 'Unassigned'}</td>
            <td>{d.status.replaceAll('_', ' ')}</td>
            <td>{d.assignments?.map((a) => a.order_reference || a.order_id).join(', ') || 'None'}</td>
            <td>
              {d.latitude != null && d.longitude != null ? (
                <a
                  rel="noreferrer"
                  target="_blank"
                  href={`https://www.google.com/maps/search/?api=1&query=${d.latitude},${d.longitude}`}
                  aria-label={`Open last known location for ${d.name} in a map`}
                >
                  {d.latitude.toFixed(5)}, {d.longitude.toFixed(5)}
                </a>
              ) : (
                'Unavailable'
              )}
            </td>
            <td>
              {d.stale && <strong className="delivery-stale">Stale · </strong>}
              {d.last_ping_at ? cairoTime(d.last_ping_at) : 'No GPS update'}
            </td>
          </tr>
        ))}
      </ReportTable>
      <ReportTable
        title="Delivery companies"
        count={r.companies.length}
        headings={[
          'Company',
          'Registered',
          'Online now',
          'On delivery now',
          'Completing drivers',
          ...(admin ? ['Current contract commission'] : []),
        ]}
        note="Registered, online and on delivery describe the current roster. Completing drivers counts each driver once during the selected period."
      >
        {r.companies.map((c) => (
          <tr key={c.company_id || 'none'}>
            <th scope="row">{c.company_name}</th>
            <td>{c.registered}</td>
            <td>{c.online}</td>
            <td>{c.on_job}</td>
            <td>{c.active_drivers}</td>
            {admin && (
              <td>
                {!c.company_id
                  ? '—'
                  : c.commission_percent == null
                    ? 'Rate missing'
                    : c.commission_percent + '%'}
              </td>
            )}
          </tr>
        ))}
      </ReportTable>
      <ReportTable
        title="Orders by company"
        count={r.companies.length}
        headings={['Company', ...countColumns, 'Share of completions', 'Completion rate', ...distances]}
        note="Completion rate counts orders placed in the period that were delivered by its end. Distance covers pickup to drop-off for completed deliveries."
      >
        {r.companies.map((c) => (
          <tr key={c.company_id || 'none'}>
            <th scope="row">{c.company_name}</th>
            <td>{c.placed}</td>
            <td>{c.completed}</td>
            <td>{c.cancelled}</td>
            <td>{rate(c.completed, c.all_completed)}</td>
            <td>{rate(c.completed_cohort, c.placed_cohort)}</td>
            <td>{knownDistance(c)}</td>
            <td>{km(c.gps_km)}</td>
            <td>{km(c.estimated_km)}</td>
            <td>{c.missing_distance}</td>
          </tr>
        ))}
      </ReportTable>
      <ReportTable
        title="Driver totals"
        count={r.driver_totals.length}
        headings={['Driver', 'Company', ...countColumns, ...distances]}
      >
        {r.driver_totals.map((d) => (
          <tr key={`${d.driver_id}-${d.company_id}`}>
            <th scope="row">{d.driver_name ?? 'Unassigned'}</th>
            <td>{d.company_name ?? 'Unassigned'}</td>
            <td>{d.placed}</td>
            <td>{d.completed}</td>
            <td>{d.cancelled}</td>
            <td>{knownDistance(d)}</td>
            <td>{km(d.gps_km)}</td>
            <td>{km(d.estimated_km)}</td>
            <td>{d.missing_distance}</td>
          </tr>
        ))}
      </ReportTable>
      <details className="delivery-details">
        <summary>Orders by {grain}</summary>
        <ReportTable
          title="Order activity"
          headings={['Period starts (Cairo)', ...countColumns]}
          count={r.buckets.length}
        >
          {r.buckets.map((b) => (
            <tr key={b.bucket_start}>
              <th scope="row">{cairoTime(b.bucket_start)}</th>
              <td>{b.placed}</td>
              <td>{b.completed}</td>
              <td>{b.cancelled}</td>
            </tr>
          ))}
        </ReportTable>
      </details>
    </>
  );
}
export function CompletedDeliveries({ rows }: { rows: Delivery[] }) {
  return (
    <ReportTable
      title="Completed deliveries"
      headings={['Order', 'Delivered (Cairo)', 'Driver', 'Company', 'Pickup to drop-off', 'Distance source']}
      count={rows.length}
    >
      {rows.map((d) => (
        <tr key={d.order_id}>
          <th scope="row" title={d.order_id}>
            {d.order_reference || d.order_id}
          </th>
          <td>{cairoTime(d.delivered_at)}</td>
          <td>{d.driver_name ?? 'Unassigned'}</td>
          <td>{d.company_name ?? 'Unassigned'}</td>
          <td>{d.distance_km == null ? 'Unavailable' : km(d.distance_km) + ' km'}</td>
          <td>
            {
              { gps: 'GPS measured', estimated: 'Straight-line estimate', unavailable: 'Unavailable' }[
                d.distance_source
              ]
            }
          </td>
        </tr>
      ))}
    </ReportTable>
  );
}
