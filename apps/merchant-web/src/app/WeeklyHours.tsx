'use client';

import { useId, useRef, useState } from 'react';
import type { ServicePeriod } from '@/lib/serviceHours';
import { useMerchantLanguage } from './MerchantLanguage';

const names = [
  ['Sunday', 'الأحد'], ['Monday', 'الاثنين'], ['Tuesday', 'الثلاثاء'], ['Wednesday', 'الأربعاء'],
  ['Thursday', 'الخميس'], ['Friday', 'الجمعة'], ['Saturday', 'السبت'],
] as const;

export function WeeklyHours({ hours, change }: {
  hours: ServicePeriod[] | null;
  change: (next: ServicePeriod[] | null) => void;
}) {
  const { text } = useMerchantLanguage();
  const [day, setDay] = useState(0);
  const listId = useId();
  const previousHours = useRef<ServicePeriod[]>([]);
  const carriedHours = hours?.find(period => period.weekday === (day + 6) % 7 &&
    period.closes_at > '00:00' && period.closes_at < period.opens_at);
  return <div className="service-week">
    <label className="service-check"><input type="checkbox" checked={hours !== null}
      onChange={event => {
        if (hours !== null) previousHours.current = hours;
        change(event.target.checked ? previousHours.current : null);
      }} />
      {text('Use weekly service hours', 'تفعيل مواعيد العمل الأسبوعية')}</label>
    {hours !== null && <>
      <label>{text('Day', 'اليوم')}
        <select value={day} aria-controls={listId} onChange={event => setDay(Number(event.target.value))}>
          {names.map(([en, ar], index) => <option key={en} value={index}>{text(en, ar)}</option>)}
        </select>
      </label>
      <div id={listId}>
        {carriedHours && <p>{text('The previous day’s shift runs until', 'تمتد فترة اليوم السابق حتى')} <bdi>{carriedHours.closes_at}</bdi></p>}
        {!carriedHours && hours.every(p => p.weekday !== day) && <p>{text('Closed on this day', 'مغلق في هذا اليوم')}</p>}
        {hours.map((period, index) => period.weekday !== day ? null : <div className="service-period" key={index}>
          <label>{text('Opens', 'يفتح')}<input aria-label={text('Opening time', 'وقت الفتح')} type="time"
            value={period.opens_at} onChange={event => change(hours.map((p, i) => i === index ? { ...p, opens_at: event.target.value } : p))} /></label>
          <label>{text('Closes', 'يغلق')}<input aria-label={text('Closing time', 'وقت الإغلاق')} type="time"
            value={period.closes_at === '24:00' ? '00:00' : period.closes_at}
            onChange={event => change(hours.map((p, i) => i === index ? { ...p, closes_at: event.target.value === '00:00' ? '24:00' : event.target.value } : p))} /></label>
          <button type="button" onClick={() => change(hours.filter((_, i) => i !== index))}>{text('Remove period', 'حذف الفترة')}</button>
          {period.opens_at === '00:00' && period.closes_at === '24:00' && <small>{text('All day, midnight to midnight', 'طوال اليوم، من منتصف الليل إلى منتصف الليل')}</small>}
          {period.opens_at && period.closes_at && period.closes_at < period.opens_at &&
            <small>{text('Closes the following day', 'يغلق في اليوم التالي')}</small>}
        </div>)}
      </div>
      <div className="service-actions">
        <button type="button" onClick={() => change([...hours, { weekday: day, opens_at: '', closes_at: '' }])}>
          {text('Add period', 'إضافة فترة')}</button>
        <button type="button" onClick={() => change([...hours.filter(p => p.weekday !== day), { weekday: day, opens_at: '00:00', closes_at: '24:00' }])}>
          {text('Open 24 hours', 'مفتوح ٢٤ ساعة')}</button>
      </div>
    </>}
  </div>;
}
