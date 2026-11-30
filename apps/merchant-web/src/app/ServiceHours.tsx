'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { invalidPeriods, readSettings, sameHours, sameSettings, type Availability, type ServicePeriod, type ServiceSettings } from '@/lib/serviceHours';
import { useMerchantLanguage } from './MerchantLanguage';
import { WeeklyHours } from './WeeklyHours';
import './service-hours.css';

type SettingsChange = { hours: ServicePeriod[] | null; until: string | null; editingHours: boolean; revision: number };
type Feedback = 'saved' | 'conflict' | 'notSaved' | null;

function HoursEditor({ restaurantId, clockOffset, onSaved }: { restaurantId: string; clockOffset: number | null; onSaved: () => void }) {
  const { text, language } = useMerchantLanguage();
  const [settings, setSettings] = useState<ServiceSettings | null>(null);
  const [draft, setDraft] = useState<ServicePeriod[] | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [working, setWorking] = useState(false);
  const pending = useRef<SettingsChange | null>(null);
  const active = useRef(false);
  const seq = useRef(0);
  const lock = useRef(false);

  const read = useCallback(async () => {
    const { data, error } = await createSupabaseBrowserClient().rpc('get_restaurant_service_settings', { p_restaurant_id: restaurantId });
    if (error) throw error;
    return readSettings(data, restaurantId);
  }, [restaurantId]);

  const reconcile = useCallback(async () => {
    const request = ++seq.current;
    try {
      const fresh = await read();
      if (!active.current || request !== seq.current) return;
      const attempted = pending.current;
      setSettings(fresh);
      setReadFailed(false);
      if (!attempted) {
        setDraft(fresh.weekly_hours);
      } else if (sameSettings(fresh, attempted.hours, attempted.until)) {
        if (attempted.editingHours) setDraft(fresh.weekly_hours);
        setFeedback('saved');
      } else if (fresh.revision !== attempted.revision) {
        setDraft(fresh.weekly_hours);
        setFeedback('conflict');
      } else {
        setFeedback('notSaved');
      }
      pending.current = null;
      onSaved();
    } catch {
      if (active.current && request === seq.current) setReadFailed(true);
    }
  }, [read, onSaved]);

  useEffect(() => {
    active.current = true;
    void reconcile();
    return () => { active.current = false; seq.current++; };
  }, [reconcile]);

  async function checkRecorded() {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    try { await reconcile(); }
    finally { lock.current = false; if (active.current) setWorking(false); }
  }

  async function apply(hours: ServicePeriod[] | null, until: string | null, editingHours: boolean) {
    if (!settings || readFailed || pending.current || lock.current || invalidPeriods(hours)) return;
    lock.current = true;
    setWorking(true);
    setFeedback(null);
    seq.current++;
    pending.current = { hours, until, editingHours, revision: settings.revision };
    try {
      // The revision protects another manager's edit. A lost reply always goes through a read.
      await createSupabaseBrowserClient().rpc('set_restaurant_service_settings', {
        p_restaurant_id: restaurantId, p_weekly_hours: hours, p_paused_until: until, p_expected_revision: settings.revision,
      });
    } catch {
      // A network error can follow a committed change. Keep the intended value for readback.
    } finally {
      if (active.current) await reconcile();
      lock.current = false;
      if (active.current) setWorking(false);
    }
  }

  const error = invalidPeriods(draft);
  const pausedUntil = settings?.paused_until && clockOffset !== null && Date.parse(settings.paused_until) > Date.now() + clockOffset
    ? settings.paused_until : null;
  return <div className="service-editor">
    {readFailed && <div role="alert">{text('Could not verify the saved settings.', 'تعذّر التحقق من الإعدادات المحفوظة.')}
      {' '}<button type="button" disabled={working} onClick={checkRecorded}>{text('Check saved settings', 'تحقق من الإعدادات المحفوظة')}</button></div>}
    {!settings && !readFailed && <p role="status">{text('Loading service hours…', 'جارٍ تحميل مواعيد العمل…')}</p>}
    {settings && <fieldset disabled={working || readFailed}>
      <legend>{text('Temporary pause', 'إيقاف مؤقت')}</legend>
      {pausedUntil && <p>{text('Paused until', 'متوقف حتى')} {cairoTime(pausedUntil, language)}</p>}
      <div className="service-actions">
        {[15, 30, 60].map(minutes => <button key={minutes} type="button" disabled={clockOffset === null}
          onClick={() => { if (clockOffset !== null) void apply(settings.weekly_hours, new Date(Date.now() + clockOffset + minutes * 60000).toISOString(), false); }}>
          {text('Pause ' + minutes + ' min', 'إيقاف ' + minutes.toLocaleString('ar-EG') + ' دقيقة')}</button>)}
        {pausedUntil && <button type="button" onClick={() => apply(settings.weekly_hours, null, false)}>{text('End timed pause', 'إنهاء الإيقاف المؤقت')}</button>}
      </div>
    </fieldset>}
    {settings && <fieldset disabled={working || readFailed}>
      <legend>{text('Weekly schedule', 'الجدول الأسبوعي')}</legend>
      <p>{text('All times are local to Sharm el-Sheikh.', 'كل المواعيد بتوقيت شرم الشيخ.')}</p>
      <WeeklyHours hours={draft} change={next => { setDraft(next); setFeedback(null); }} />
      {error && <p role="alert">{error === 'overlap' ? text('Two periods overlap. Check overnight shifts as well.', 'توجد فترتان متداخلتان. راجع أيضًا الفترات الممتدة لليوم التالي.')
        : error === 'limit' ? text('Use up to 56 periods per week.', 'يمكن إضافة ٥٦ فترة أسبوعيًا بحد أقصى.')
        : text('Enter an opening and closing time for every period.', 'أدخل وقت الفتح والإغلاق لكل فترة.')}</p>}
      <button className="service-save" type="button" disabled={!!error || sameHours(settings.weekly_hours, draft)}
        onClick={() => apply(draft, clockOffset === null || pausedUntil ? settings.paused_until : null, true)}>{draft?.length === 0
          ? text('Save · closed all week', 'حفظ · مغلق طوال الأسبوع') : text('Save hours', 'حفظ المواعيد')}</button>
    </fieldset>}
    {feedback && <p role="status">{feedback === 'saved' ? text('Saved settings verified.', 'تم التحقق من الإعدادات المحفوظة.')
      : feedback === 'conflict' ? text('Another change was saved. Review the current hours before editing again.', 'حُفظ تعديل آخر. راجع المواعيد الحالية قبل تعديلها مجددًا.')
        : text('Your change was not saved. Check the settings before trying again.', 'لم يُحفظ تعديلك. راجع الإعدادات قبل إعادة المحاولة.')}</p>}
  </div>;
}

function cairoTime(iso: string, language: string) {
  return new Date(iso).toLocaleString(language === 'ar' ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo', weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

export function ServiceHours({ restaurantId, manualOpen, editable }: { restaurantId: string; manualOpen: boolean; editable: boolean }) {
  const { text, language, direction } = useMerchantLanguage();
  const [opened, setOpened] = useState(false);
  const [current, setCurrent] = useState<Availability | null>(null);
  const [clockOffset, setClockOffset] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++seq.current;
    try {
      const { data, error } = await createSupabaseBrowserClient().rpc('get_restaurant_availability', { p_restaurant_ids: [restaurantId] });
      const row = data?.[0];
      if (error || row?.restaurant_id !== restaurantId || typeof row.is_open !== 'boolean' ||
        !['open', 'paused', 'manual_closed', 'outside_hours'].includes(row.reason) || !Number.isFinite(Date.parse(row.evaluated_at))) {
        throw error ?? new Error('No confirmed availability');
      }
      if (request !== seq.current) return;
      setCurrent(row);
      setClockOffset(Date.parse(row.evaluated_at) - Date.now());
      setFailed(false);
    } catch { if (request === seq.current) setFailed(true); }
  }, [restaurantId]);
  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    const interval = setInterval(onVisible, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => { seq.current++; clearInterval(interval); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('online', onVisible); };
  }, [refresh, manualOpen]);
  useEffect(() => {
    if (!current?.next_open_at || clockOffset === null) return;
    const delay = Date.parse(current.next_open_at) - Date.now() - clockOffset;
    if (delay <= 0 || delay > 60_000) return;
    const timer = setTimeout(refresh, delay + 150);
    return () => clearTimeout(timer);
  }, [current, clockOffset, refresh]);

  const description = !current || failed ? text('Availability unconfirmed', 'التوفر غير مؤكد') :
    current.is_open ? text('Accepting orders', 'يستقبل الطلبات') : current.reason === 'paused' ? text('Temporarily paused', 'متوقف مؤقتًا') :
    current.reason === 'manual_closed' ? text('Manually closed', 'مغلق يدويًا') : text('Outside service hours', 'خارج مواعيد العمل');
  return <details className="service-hours" dir={direction} onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <summary>{text('Service hours', 'مواعيد العمل')} <span>{description}</span></summary>
    {opened && <>
      {failed && <button type="button" onClick={refresh}>{text('Check availability', 'تحقق من التوفر')}</button>}
      {!failed && current?.next_open_at && !current.is_open && <p>{text('Next opening', 'الفتح القادم')} · {cairoTime(current.next_open_at, language)}</p>}
      {editable && <HoursEditor restaurantId={restaurantId} clockOffset={failed ? null : clockOffset} onSaved={refresh} />}
    </>}
  </details>;
}
