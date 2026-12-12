'use client';

import { useState } from 'react';
import { cairoTime, type DeliveryReport } from '@/lib/deliveryOperations';
import { useOpsLanguage } from '@/lib/opsLanguage';

const series = ['placed', 'completed', 'cancelled'] as const;

export function Activity({ report, onDriver }: { report: DeliveryReport; onDriver: (id: string) => void }) {
  const { label, arabic } = useOpsLanguage();
  const [metric, setMetric] = useState<typeof series[number]>('placed');
  const [period, setPeriod] = useState('');
  const [pin, setPin] = useState('');
  const labels = { placed: label('Placed','واردة'), completed: label('Completed','مكتملة'), cancelled: label('Cancelled','ملغاة') };
  const { buckets, drivers } = report;
  const max = Math.max(1, ...buckets.map(row => row[metric]));
  const current = buckets.find(row => row.bucket_start === period) ?? buckets[0];
  const num = (n: number) => n.toLocaleString(arabic ? 'ar-EG' : 'en-GB');

  // Project the last reported coordinates locally. Never send a fleet of locations to a map provider.
  const points = drivers.flatMap(driver => {
    const { latitude, longitude } = driver;
    if (latitude == null || longitude == null || !Number.isFinite(latitude) || !Number.isFinite(longitude)
        || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return [];
    return [{ driver, latitude, longitude }];
  });
  const selected = points.find(p => p.driver.id === pin) ?? points[0];
  const bounds = (values: number[]) => {
    if (!values.length) return { middle: 0, span: 0 };
    const lo = Math.min(...values), hi = Math.max(...values);
    return { middle: (lo + hi) / 2, span: hi - lo };
  };
  const lat = bounds(points.map(p => p.latitude));
  const lng = bounds(points.map(p => p.longitude));
  const cos = Math.cos(lat.middle * Math.PI / 180);
  const scale = 80 / Math.max(lat.span, lng.span * cos / 2, 0.005);

  return <div className="delivery-insights" dir={arabic ? 'rtl' : 'ltr'}>
    <section className="delivery-section">
      <h2>{label('Order activity','حركة الطلبات')}</h2>
      <div className="delivery-actions">
        {series.map(key => <button key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>{labels[key]}</button>)}
      </div>
      {current ? <>
        <div className="activity-chart" dir="ltr" aria-label={labels[metric]} role="group">
          {buckets.map(row => <button key={row.bucket_start}
            title={cairoTime(row.bucket_start) + ' · ' + num(row[metric])}
            aria-label={cairoTime(row.bucket_start) + ' · ' + num(row[metric])}
            aria-pressed={row === current} onClick={() => setPeriod(row.bucket_start)}>
            <span style={{ height: (row[metric] / max * 100) + '%' }} />
          </button>)}
        </div>
        <div className="activity-dates" dir="ltr"><small>{cairoTime(buckets[0].bucket_start)}</small><small>{cairoTime(buckets[buckets.length - 1].bucket_start)}</small></div>
        <p aria-live="polite"><bdi>{cairoTime(current.bucket_start)}</bdi><br />
          {series.map(key => labels[key] + ' ' + num(current[key])).join(' · ')}</p>
      </> : <p>{label('No matching periods.','لا توجد فترات مطابقة.')}</p>}
    </section>
    <section className="delivery-section">
      <h2>{label('Last driver positions','آخر مواقع السائقين')}</h2>
      <p>{label('Reported coordinates · north up','الإحداثيات المبلّغ عنها · الشمال للأعلى')} · {num(points.length)} / {num(drivers.length)}</p>
      {selected ? <>
        <div className="driver-positions" dir="ltr">
          {points.map(({ driver, latitude, longitude }) => <button key={driver.id}
            style={{ left: (50 + (longitude - lng.middle) * cos * scale / 2) + '%', top: (50 - (latitude - lat.middle) * scale) + '%' }}
            title={driver.name} aria-label={driver.name} aria-pressed={driver.id === selected.driver.id}
            className={driver.stale || !driver.last_ping_at ? 'stale' : ''} onClick={() => setPin(driver.id)} />)}
        </div>
        <div className="delivery-actions">
          <select aria-label={label('Locate driver','موقع السائق')} value={selected.driver.id} onChange={e => setPin(e.target.value)}>
            {points.map(({driver}) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}
          </select>
          <button onClick={() => onDriver(selected.driver.id)}>{label('Filter report','تصفية التقرير')}</button>
          <a target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${selected.latitude},${selected.longitude}`}>{label('Open map','فتح الخريطة')}</a>
        </div>
        <p aria-live="polite">{selected.driver.name} · {selected.driver.stale && <strong className="delivery-stale">{label('Stale','موقع قديم')} · </strong>}
          {selected.driver.last_ping_at ? cairoTime(selected.driver.last_ping_at) : label('No GPS update','لا يوجد تحديث للموقع')}</p>
      </> : <p>{label('No positions in this selection.','لا توجد مواقع متاحة لهذه التصفية.')}</p>}
    </section>
  </div>;
}
