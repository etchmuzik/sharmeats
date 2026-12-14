'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CAIRO, cairoDay } from '@/lib/deliveryOperations';
import { useOpsLanguage } from '@/lib/opsLanguage';
import { actions, conflict, totals, validWindow, type Action, type Placement, type Slot } from './bookings';
import { useBookings } from './useBookings';

const button = 'rounded-lg border border-line bg-[var(--card)] px-3 py-2 min-h-11 text-sm font-semibold hover:border-ink3 disabled:opacity-50';
const field = 'mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-line bg-white px-3 py-2 text-base font-normal text-ink';
const primary = 'rounded-lg bg-[var(--deep)] px-4 py-2 min-h-11 text-sm font-bold text-white hover:bg-ink disabled:opacity-50';
const slots = ['home', 'browse'] as const;

export default function SponsoredPage() {
  const { arabic, label: t, toggleLanguage } = useOpsLanguage();
  const { status, snapshot, refresh, saving, save } = useBookings();
  const busy = status === 'loading' || saving;
  const today = cairoDay(new Date());
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(today);
  const [slot, setSlot] = useState<Slot>('home');
  const [restaurantId, setRestaurantId] = useState('');
  const [fee, setFee] = useState('');
  const rows = snapshot?.rows ?? [];
  const venue = snapshot?.venues.find(r => r.id === restaurantId);
  const validDates = validWindow(start, end);
  const validFee = /^[0-9]+$/.test(fee) && Number(fee) > 0 && Number(fee) <= 2147483647;
  const available = validDates && !conflict(rows, slot, start, end);
  const { booked, collected, pendingRefund } = totals(rows);

  const locale = arabic ? 'ar-EG' : 'en-GB';
  const number = new Intl.NumberFormat(locale);
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const money = (value: number) => number.format(value) + t(' EGP', ' ج.م.');
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: CAIRO });
  const period = (from: string, to: string) => date.formatRange(new Date(from), new Date(to));
  const names = { home: t('Home', 'الرئيسية'), browse: t('Browse', 'تصفّح') };
  const labels = {
    reserved: t('Reserved', 'محجوز'), scheduled: t('Scheduled', 'مجدول'),
    active: t('Active', 'نشط'), ended: t('Ended', 'انتهى'), cancelled: t('Cancelled', 'ملغى'),
  };
  const commands = {
    pay: t('Record payment', 'تسجيل السداد'), cancel: t('Cancel booking', 'إلغاء الحجز'),
    refund: t('Record refund', 'تسجيل ردّ المبلغ'),
  };

  async function reserve() {
    if (!available || !validFee || !venue || busy) return;
    const confirm = t('Reserve this slot? It stays hidden until payment is recorded.', 'تأكيد حجز المساحة؟ يظل الإعلان مخفيًا حتى تسجيل السداد.');
    const ok = await save({
      p_restaurant_id: venue.id, p_slot: slot, p_starts_on: start, p_ends_on: end, p_fee_egp: Number(fee),
    }, confirm + '\n\n' + [venue.name, names[slot], period(start, end), money(Number(fee))].join(' · '));
    if (ok) { setRestaurantId(''); setFee(''); }
  }

  function change(row: Placement, action: Action) {
    const confirmation = {
      pay: t('Confirm you received the full fee outside Sharm Eats. The ad can appear from the start date.',
        'أكّد استلام الرسوم كاملة خارج التطبيق. يمكن عرض الإعلان من تاريخ البداية.'),
      cancel: row.paid_at
        ? t('Cancel this ad and release the slot? Refund the payment separately and then record it here.',
          'إلغاء الإعلان وإتاحة المساحة؟ أعد المبلغ بشكل منفصل ثم سجّل ردّه هنا.')
        : t('Cancel this booking and release the slot?', 'إلغاء الحجز وإتاحة المساحة؟'),
      refund: t('Confirm you already returned the full fee outside Sharm Eats.', 'أكّد أنك رددت الرسوم كاملة خارج التطبيق.'),
    };
    const p_action = action === 'cancel' && row.paid_at ? 'cancel_paid' : action;
    void save({ p_id: row.id, p_action }, confirmation[action] + '\n\n' +
      [row.restaurant_name, names[row.slot], period(row.starts_on, row.ends_on), money(row.fee_egp)].join(' · '));
  }

  return <main dir={arabic ? 'rtl' : 'ltr'} lang={arabic ? 'ar' : 'en'} className="mx-auto max-w-7xl space-y-5 p-4 sm:p-7">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
      <div>
        <h1 className="text-lg">{t('Sponsored placements', 'الإعلانات المدفوعة')}</h1>
        <p className="text-sm text-ink2">{t('One restaurant per screen per day. All dates follow Cairo time.',
          'مطعم واحد لكل شاشة في اليوم. جميع التواريخ بتوقيت القاهرة.')}</p>
      </div>
      <div className="flex gap-2">
        <button className={button} onClick={toggleLanguage} lang={arabic ? 'en' : 'ar'}>{arabic ? 'English' : 'العربية'}</button>
        {status !== 'denied' && <button className={button} disabled={busy} onClick={refresh}>{t('Refresh', 'تحديث')}</button>}
      </div>
    </header>
    {status === 'denied' && <div role="alert">
      <p>{t('Sign in with a verified admin account to manage bookings.', 'سجّل الدخول بحساب مسؤول موثّق لإدارة الحجوزات.')}</p>
      <Link className="font-bold underline" href="/login">{t('Sign in', 'تسجيل الدخول')}</Link>
    </div>}
    {status === 'error' && <p role="alert">{t('Could not load bookings. Refresh before making changes.', 'تعذّر تحميل الحجوزات. حدّث الصفحة قبل إجراء أي تعديل.')}</p>}
    {busy && <p role="status">{saving ? t('Updating booking…', 'جارٍ تحديث الحجز…') : t('Loading bookings…', 'جارٍ تحميل الحجوزات…')}</p>}
    {snapshot && <>
      <form className="rounded-2xl border border-line bg-[var(--card)] p-4 sm:p-5"
        onSubmit={e => { e.preventDefault(); void reserve(); }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm font-semibold sm:grid-cols-2 xl:grid-cols-4">
          <legend className="mb-3 text-xl font-bold">{t('Reserve a placement', 'حجز مساحة إعلانية')}</legend>
          <label className="min-w-0">{t('Restaurant', 'المطعم')}
            <select className={field} value={venue?.id ?? ''} onChange={e => setRestaurantId(e.target.value)} required>
              <option value="">{snapshot.venues.length ? t('Choose a restaurant', 'اختر مطعمًا') : t('No eligible restaurants', 'لا توجد مطاعم مؤهلة')}</option>
              {snapshot.venues.map(r => <option key={r.id} value={r.id} dir="auto">{r.name}</option>)}
            </select>
          </label>
          <label className="min-w-0">{t('First day', 'اليوم الأول')}
            <input className={field} type="date" min={today} value={start} required
              onChange={e => { const day = e.target.value; setStart(day); if (end < day) setEnd(day); }} />
          </label>
          <label className="min-w-0">{t('Last day (included)', 'اليوم الأخير (شامل)')}
            <input className={field} type="date" min={start || today} value={end} onChange={e => setEnd(e.target.value)} required />
          </label>
          <label className="min-w-0">{t('Total fee (EGP)', 'إجمالي الرسوم بالجنيه')}
            <input className={field} inputMode="numeric" required value={fee} onChange={e =>
              setFee(e.target.value.replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 1632)))} />
          </label>
          {(!validDates || (fee && !validFee)) && <p role="alert" className="col-span-full text-accent">
            {!validDates ? t('Choose today or a later date and include at least one day.', 'اختر اليوم أو تاريخًا لاحقًا لفترة لا تقل عن يوم.')
              : t('Use a positive whole amount in EGP.', 'اكتب مبلغًا صحيحًا أكبر من صفر بالجنيه.')}
          </p>}
          <div className="col-span-full grid min-w-0 gap-3 sm:grid-cols-2" aria-live="polite">
            {slots.map(key => {
              const taken = validDates && conflict(rows, key, start, end);
              return <label key={key} className={'flex min-w-0 cursor-pointer items-start gap-3 rounded-lg border p-3 ' +
                (slot === key ? 'border-ink2 bg-greensoft' : 'border-line')}>
                <input type="radio" name="slot" checked={slot === key} className="mt-1 accent-ink" onChange={() => setSlot(key)} />
                <span className="min-w-0 break-words">
                  <span className="block font-bold">{names[key]}</span>
                  <span className="block font-normal text-ink2">{key === 'home' ? t('Below the cuisine shortcuts', 'تحت اختصارات المطابخ')
                    : t('First among matching restaurants with Recommended sorting', 'أول المطاعم المطابقة عند اختيار الترتيب المقترح')}</span>
                  {validDates && (taken ? <span className="text-accent">{t('Booked', 'محجوز')} · <bdi>{taken.restaurant_name}</bdi> · {period(taken.starts_on, taken.ends_on)}</span>
                    : <span className="text-green">{t('Available', 'متاح')}</span>)}
                </span>
              </label>;
            })}
          </div>
          <div className="col-span-full flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-prose font-normal text-ink2">{t('Record the payment after collecting it separately. The sponsored card appears only while the restaurant is open.',
              'سجّل السداد بعد تحصيل المبلغ خارج التطبيق. يُعرض الإعلان فقط أثناء فتح المطعم.')}</p>
            <button type="submit" className={primary} disabled={!venue || !validFee || !available}>{t('Reserve slot', 'حجز المساحة')}</button>
          </div>
        </fieldset>
      </form>
      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xl font-bold">{t('Bookings', 'الحجوزات')}</h2>
          <p className="text-sm text-ink2">{t('Updated', 'آخر تحديث')} {snapshot.at.toLocaleTimeString(locale, { timeStyle: 'short', timeZone: CAIRO })}</p>
        </div>
        {!rows.length ? <p>{t('No bookings yet.', 'لا توجد حجوزات بعد.')}</p> : <>
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm tabular-nums">
            {[[t('Booked fees incl. reservations', 'الرسوم شاملة الحجوزات المعلّقة'), money(booked)],
              [t('Received less refunds', 'المحصّل بعد ردّ المبالغ'), money(collected)],
              [t('Awaiting refund', 'مبالغ بانتظار الردّ'), money(pendingRefund)]].map(([label, value]) =>
              <div key={label}><dt className="text-ink2">{label}</dt><dd className="text-base font-bold">{value}</dd></div>)}
          </dl>
          <div className="divide-y divide-line rounded-xl border border-line bg-[var(--card)]">
            {rows.map(row => <article key={row.id} className="grid min-w-0 items-center gap-3 p-4 text-sm sm:grid-cols-2 xl:grid-cols-[1.5fr_1fr_1fr_auto]">
              <div className="min-w-0 break-words">
                <h3 className="text-base font-bold"><bdi>{row.restaurant_name}</bdi> · {names[row.slot]}</h3>
                <p>{period(row.starts_on, row.ends_on)}</p>
                <p className={row.status === 'active' && row.eligible ? 'font-semibold text-green' : 'text-ink2'}>{labels[row.status]}</p>
                {!row.eligible && !row.cancelled_at && row.status !== 'ended' &&
                  <p className="font-semibold text-accent">{t('Hidden. Restaurant ineligible.', 'الإعلان مخفي. المطعم غير مؤهل.')}</p>}
              </div>
              <div>
                <p className="font-bold">{money(row.fee_egp)}</p>
                <p className={row.paid_at && row.cancelled_at && !row.refunded_at ? 'font-semibold text-amber' : 'text-ink2'}>
                  {row.refunded_at ? t('Refunded', 'تم ردّ المبلغ') : !row.paid_at ? t('Unpaid', 'غير مدفوع') :
                    row.cancelled_at ? t('Refund due', 'مطلوب ردّ المبلغ') : t('Paid', 'مدفوع')}
                </p>
              </div>
              <div className="tabular-nums">
                <p>{t('Views', 'المشاهدات')} {number.format(row.views)} · {t('Taps', 'النقرات')} {number.format(row.taps)}</p>
                <p className="text-ink2">{row.views ? percent.format(row.taps / row.views) + t(' tap rate', ' معدل النقر')
                  : t('No tap rate yet', 'لا يتوفر معدل النقر بعد')}</p>
              </div>
              <div className="flex flex-wrap gap-2 sm:justify-end">
                {actions(row).map(action => <button key={action} className={action === 'cancel' ? button + ' text-accent' : primary}
                  disabled={busy} onClick={() => change(row, action)}>{commands[action]}</button>)}
              </div>
            </article>)}
          </div>
          <p className="text-sm text-ink2">{t('Views and taps are estimates. Fees are fixed for the booking period.',
            'المشاهدات والنقرات تقديرية. الرسوم ثابتة طوال فترة الحجز.')}</p>
        </>}
      </section>
    </>}
  </main>;
}
