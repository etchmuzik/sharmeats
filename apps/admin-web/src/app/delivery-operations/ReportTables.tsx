import { useOpsLanguage } from '@/lib/opsLanguage';
import type { ReactNode } from 'react';
import { cairoTime, rate, type Delivery, type DeliveryReport, type Grain } from '@/lib/deliveryOperations';

const translations: Record<string, string> = {
  'Driver tracker':'تتبع السائقين', Driver:'السائق', Company:'الشركة', Status:'الحالة', 'Current orders':'الطلبات الحالية',
  'Last known location':'آخر موقع معروف', 'Last location received (Cairo)':'آخر تحديث للموقع (القاهرة)',
  'Delivery companies':'شركات التوصيل', Registered:'مسجلون', 'Online now':'متصلون الآن', 'On delivery now':'قيد التوصيل الآن',
  'Completing drivers':'سائقون أكملوا طلبات', 'Current contract commission':'العمولة الحالية', 'Orders by company':'طلبات الشركات',
  Placed:'واردة', Completed:'مكتملة', Cancelled:'ملغاة', 'Share of completions':'حصة الطلبات المكتملة', 'Completion rate':'نسبة الإتمام',
  'Known distance (km)':'المسافة المعروفة (كم)', 'GPS km':'المسافة المقاسة (كم)', 'Estimated km':'المسافة المقدرة (كم)',
  'Distance unavailable':'بلا مسافة مسجلة', 'Driver totals':'إجماليات السائقين', 'Order activity':'حركة الطلبات',
  'Period starts (Cairo)':'بداية الفترة (القاهرة)', 'Completed deliveries':'التوصيلات المكتملة', Order:'الطلب',
  'Delivered (Cairo)':'وقت التسليم (القاهرة)', 'Pickup to drop-off':'من الاستلام للتسليم', 'Distance source':'مصدر المسافة',
};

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
  const { arabic, label } = useOpsLanguage();
  const translate = (value: string) => arabic ? translations[value] ?? value : value;
  return (
    <section className="delivery-section">
      <h2>{translate(title)}</h2>
      {note && <p>{note}</p>}
      {count ? (
        <div className="delivery-scroll" tabIndex={0} role="region" aria-label={translate(title)}>
          <table>
            <thead>
              <tr>
                {headings.map((h) => (
                  <th key={h} scope="col">
                    {translate(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      ) : (
        <p>{label('No matching records.', 'لا توجد سجلات مطابقة.')}</p>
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
  const { label } = useOpsLanguage();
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
            <td>{d.company_name ?? label('Unassigned','غير محدد')}</td>
            <td>{d.status.replaceAll('_', ' ')}</td>
            <td>{d.assignments?.length ? d.assignments.map(a => <a className="me-2" key={a.order_id} href={`/#order-${a.order_id}`}>{a.order_reference || a.order_id}</a>) : label('None','لا يوجد')}</td>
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
              {d.stale && <strong className="delivery-stale">{label('Stale','قديم')} · </strong>}
              {d.last_ping_at ? cairoTime(d.last_ping_at) : label('No GPS update','لا يوجد تحديث للموقع')}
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
        note={label('Registered, online and on delivery describe the current roster. Completing drivers counts each driver once during the selected period.','تعرض أعداد المسجلين والمتصلين وقيد التوصيل الحالة الحالية. يُحسب كل سائق أكمل طلبًا مرة واحدة خلال الفترة.')}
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
        note={label('Completion rate counts orders placed in the period that were delivered by its end. Distance covers pickup to drop-off for completed deliveries.','نسبة الإتمام تخص الطلبات الواردة خلال الفترة والمسلّمة بنهايتها. تُحسب المسافة من الاستلام حتى التسليم للطلبات المكتملة.')}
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
            <th scope="row">{d.driver_name ?? label('Unassigned','غير محدد')}</th>
            <td>{d.company_name ?? label('Unassigned','غير محدد')}</td>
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
        <summary>{label(`Orders by ${grain}`, 'الطلبات حسب ' + { hour:'الساعة', day:'اليوم', week:'الأسبوع', month:'الشهر' }[grain])}</summary>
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
  const { label } = useOpsLanguage();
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
          <td>{d.driver_name ?? label('Unassigned','غير محدد')}</td>
          <td>{d.company_name ?? label('Unassigned','غير محدد')}</td>
          <td>{d.distance_km == null ? label('Unavailable','غير متاح') : km(d.distance_km) + label(' km',' كم')}</td>
          <td>
            {
              { gps: label('GPS measured','مقاسة بنظام GPS'), estimated: label('Straight-line estimate','تقدير بخط مستقيم'), unavailable: label('Unavailable','غير متاح') }[
                d.distance_source
              ]
            }
          </td>
        </tr>
      ))}
    </ReportTable>
  );
}
