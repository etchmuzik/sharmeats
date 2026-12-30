'use client';

import { useMerchantLanguage } from '../MerchantLanguage';
import { PartnerOverview } from './PartnerOverview';
import { MerchantApplication } from '../MerchantShell';

import { safeDisplayError } from '@/lib/displayError';

/**
 * 4-step onboarding wizard. Draft lives in localStorage (survives refresh);
 * the DB is touched exactly once, at final submit (apply_as_restaurant).
 */
import { useEffect, useMemo, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { applyAsRestaurant } from '@/lib/onboarding';
import {
  type WizardDraft, emptyDraft, loadDraft, saveDraft, clearDraft, validateStep, draftToApplication,
} from '@/lib/wizardDraft';

const CUISINES = [
  'italian','seafood','egyptian','sushi','healthy','burgers','cafe','asian',
  'pizza','breakfast','late_night','street_food','sweets',
]; // food verticals only — grocery/pharmacy onboard via ops for now

const cuisineAr: Record<string, string> = {
  italian: 'إيطالي', seafood: 'مأكولات بحرية', egyptian: 'مصري', sushi: 'سوشي', healthy: 'صحي', burgers: 'برجر', cafe: 'مقهى',
  asian: 'آسيوي', pizza: 'بيتزا', breakfast: 'فطور', late_night: 'وجبات ليلية', street_food: 'أكل شعبي', sweets: 'حلويات',
};

interface Zone { id: string; name_en: string; name_ar: string | null }

export function Wizard({ onSubmitted }: { onSubmitted: () => void }) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  // Start empty and hydrate from localStorage on mount — `window` is not
  // available during Next.js static-export prerendering, so it must never be
  // touched in a useState initializer.
  const [draft, setDraft] = useState<WizardDraft>(emptyDraft);
  const [hydrated, setHydrated] = useState(false);
  const [zones, setZones] = useState<Zone[] | null>(null);
  const [zonesFailed, setZonesFailed] = useState(false);
  const [zoneAttempt, setZoneAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    try { setDraft(loadDraft(window.localStorage)); } catch { /* Session only. */ }
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (hydrated) {
      try { saveDraft(window.localStorage, draft); } catch { /* Session only. */ }
    }
  }, [draft, hydrated]);

  useEffect(() => {
    let cancelled = false;
    setZones(null);
    setZonesFailed(false);
    async function loadZones() {
      try {
        const { data, error } = await supabase.from('zones').select('id,name_en,name_ar').eq('is_active', true);
        if (cancelled) return;
        if (error || !Array.isArray(data)) { setZonesFailed(true); return; }
        setZones((data as Zone[]).sort((a, b) => a.name_en.localeCompare(b.name_en)));
      } catch {
        if (!cancelled) setZonesFailed(true);
      }
    }
    void loadZones();
    return () => { cancelled = true; };
  }, [supabase, zoneAttempt]);

  const zoneAvailable = zones?.some(zone => zone.id === draft.zone) === true;

  const set = (patch: Partial<WizardDraft>) => setDraft((d) => ({ ...d, ...patch }));

  function next() {
    if (step === 2 && !zoneAvailable) {
      setError(text('Pick an available delivery zone first.', 'اختر منطقة توصيل متاحة أولًا.'));
      return;
    }
    const problem = validateStep(step, draft);
    if (problem) return setError(text(problem, [
      '', 'أدخل اسم المطعم ورقم الهاتف.', 'حدّد منطقة التوصيل وموقع المطعم داخل شرم الشيخ.',
      'راجع اسم صاحب الحساب وبيانات التحويل البنكي أو المحفظة.', 'وافق على شروط الشركاء لإرسال الطلب.',
    ][step]));
    setError(null);
    setStep((s) => (s < 4 ? ((s + 1) as 2 | 3 | 4) : s));
  }

  function useMyLocation() {
    setLocating(true);
    if (!navigator.geolocation) {
      setLocating(false);
      setError(text('Enter the restaurant coordinates manually.', 'أدخل إحداثيات المطعم يدويًا.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        set({ lat: Number(pos.coords.latitude.toFixed(6)), lng: Number(pos.coords.longitude.toFixed(6)) });
      },
      () => {
        setLocating(false);
        setError(text('Could not read your location — enter coordinates manually.', 'تعذّر تحديد الموقع. أدخل الإحداثيات يدويًا.'));
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  async function submit() {
    const invalidStep = ([1, 2, 3, 4] as const).find(s => validateStep(s, draft));
    if (invalidStep !== undefined) {
      setStep(invalidStep);
      return setError(text('Check the required details before submitting.', 'راجع البيانات المطلوبة قبل إرسال الطلب.'));
    }
    if (!zoneAvailable) {
      setStep(2);
      return setError(text('Pick an available delivery zone first.', 'اختر منطقة توصيل متاحة أولًا.'));
    }
    setBusy(true);
    setError(null);
    try {
      await applyAsRestaurant(supabase, draftToApplication(draft));
      try { clearDraft(window.localStorage); } catch { /* Submission already succeeded. */ }
      onSubmitted();
    } catch (e: unknown) {
      setError(safeDisplayError(e, {
        fallback: text('Could not submit your application. Please try again.', 'تعذّر تقديم الطلب. حاول مرة أخرى.'),
        known: {
          NOT_ELIGIBLE: text('Confirm your business email and resolve any pending claim.', 'أكّد بريدك وأنهِ أي طلب إدارة معلّق.'),
          PAYOUT_REQUIRED: text('Check the holder and Egyptian IBAN or mobile wallet.', 'راجع اسم صاحب الحساب ورقم الحساب الدولي المصري أو المحفظة.'),
          RESTAURANT_EXISTS: 'This restaurant has already been registered.',
          EMAIL_EXISTS: 'An account already exists for this email address.',
        },
      }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">{text('Tell us about your restaurant', 'عرّفنا بمطعمك')}</h1>
      <p className="text-sm text-ink2">{text(`Step ${step} of 4`, `الخطوة ${step} من ٤`)}</p>
      <progress aria-label={text('Application progress','تقدم الطلب')} max={4} value={step} />

      {step === 1 && (
        <section className="flex flex-col gap-3">
          <input className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('Restaurant name', 'اسم المطعم')} aria-label={text('Restaurant name', 'اسم المطعم')}
            value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          <textarea className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('Short description', 'وصف مختصر')} aria-label={text('Short description', 'وصف مختصر')}
            value={draft.description} onChange={(e) => set({ description: e.target.value })} />
          <div className="flex flex-wrap gap-2">
            {CUISINES.map((c) => (
              <button key={c} type="button"
                className={`rounded-full border border-line px-3 py-1 text-sm ${draft.cuisines.includes(c) ? 'bg-ink text-white' : 'text-ink2'}`}
                onClick={() => set({
                  cuisines: draft.cuisines.includes(c)
                    ? draft.cuisines.filter((x) => x !== c)
                    : [...draft.cuisines, c],
                })}>
                {text(c.replace('_', ' '), cuisineAr[c])}
              </button>
            ))}
          </div>
          <input type="tel" autoComplete="tel" className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('Contact phone (+20…)', 'رقم التواصل (‎+20…)')} aria-label={text('Contact phone (+20…)', 'رقم التواصل (‎+20…)')}
            value={draft.phone} onChange={(e) => set({ phone: e.target.value })} />
          <input className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('Street address', 'عنوان المطعم')} aria-label={text('Street address', 'عنوان المطعم')}
            value={draft.address} onChange={(e) => set({ address: e.target.value })} />
          <label className="flex items-center gap-2 text-sm text-ink2">
            <input type="checkbox" checked={draft.isOpen24h}
              onChange={(e) => set({ isOpen24h: e.target.checked })} />
            {text('Open 24 hours', 'يعمل على مدار الساعة')}
          </label>
        </section>
      )}

      {step === 2 && (
        <section className="flex flex-col gap-3">
          <label htmlFor="delivery-zone" className="text-sm font-medium text-ink2">{text('Delivery zone', 'منطقة التوصيل')}</label>
          <select id="delivery-zone" className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
            value={zoneAvailable ? draft.zone : ''} disabled={zones === null || zones.length === 0}
            onChange={(e) => set({ zone: e.target.value })}>
            <option value="">{text('Choose a zone…', 'اختر المنطقة…')}</option>
            {(zones ?? []).map((z) => <option key={z.id} value={z.id}>{text(z.name_en, z.name_ar || z.name_en)}</option>)}
          </select>
          {zones === null && !zonesFailed && <p role="status" className="text-sm text-ink2">{text('Loading delivery zones…', 'جارٍ تحميل مناطق التوصيل…')}</p>}
          {(zonesFailed || zones?.length === 0) && (
            <div role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">
              <p>{text('No delivery zones could be loaded. Please retry before continuing.', 'تعذّر تحميل مناطق التوصيل. حاول مجددًا قبل المتابعة.')}</p>
              <button type="button" className="mt-2 font-semibold underline" onClick={() => setZoneAttempt(n => n + 1)}>
                {text('Reload delivery zones', 'إعادة تحميل المناطق')}
              </button>
            </div>
          )}
          <button type="button" className="rounded-xl border border-line px-4 py-3 font-semibold text-ink disabled:opacity-50"
            onClick={useMyLocation} disabled={locating}>
            {locating ? text('Locating…', 'جارٍ تحديد الموقع…') : text('📍 Use my current location', 'استخدم موقعي الحالي')}
          </button>
          <div className="flex gap-2">
            <input className="w-1/2 rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" type="number" step="0.000001"
              placeholder={text('Latitude', 'خط العرض')} aria-label={text('Latitude', 'خط العرض')} value={draft.lat ?? ''}
              onChange={(e) => set({ lat: e.target.value === '' ? null : Number(e.target.value) })} />
            <input className="w-1/2 rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" type="number" step="0.000001"
              placeholder={text('Longitude', 'خط الطول')} aria-label={text('Longitude', 'خط الطول')} value={draft.lng ?? ''}
              onChange={(e) => set({ lng: e.target.value === '' ? null : Number(e.target.value) })} />
          </div>
          <p className="text-xs text-ink2">{text('Stand at the restaurant and tap the button — or paste coordinates from Google Maps.', 'اضغط الزر من داخل المطعم، أو الصق الإحداثيات من خرائط جوجل.')}</p>
        </section>
      )}

      {step === 3 && (
        <section className="flex flex-col gap-3">
          <div className="flex gap-2">
            {(['bank', 'wallet'] as const).map((m) => (
              <button key={m} type="button"
                className={`rounded-xl border border-line px-4 py-2 font-semibold ${draft.payoutMethod === m ? 'bg-ink text-white' : 'text-ink2'}`}
                onClick={() => set({ payoutMethod: m })}>
                {m === 'bank' ? text('Bank transfer', 'تحويل بنكي') : text('Mobile wallet', 'محفظة موبايل')}
              </button>
            ))}
          </div>
          {draft.payoutMethod === 'bank' ? (
            <>
              <input className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('Bank name', 'اسم البنك')} aria-label={text('Bank name', 'اسم البنك')}
                value={draft.payoutBankName} onChange={(e) => set({ payoutBankName: e.target.value })} />
              <input className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('IBAN', 'رقم الحساب الدولي المصري (IBAN)')} aria-label={text('IBAN', 'رقم الحساب الدولي المصري (IBAN)')}
                value={draft.payoutIban} onChange={(e) => set({ payoutIban: e.target.value })} />
            </>
          ) : (
            <input className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('Wallet number (+20…)', 'رقم المحفظة (‎+20…)')} aria-label={text('Wallet number (+20…)', 'رقم المحفظة (‎+20…)')}
              value={draft.payoutWallet} onChange={(e) => set({ payoutWallet: e.target.value })} />
          )}
          <input className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('Account holder name', 'اسم صاحب الحساب')} aria-label={text('Account holder name', 'اسم صاحب الحساب')}
            value={draft.payoutHolder} onChange={(e) => set({ payoutHolder: e.target.value })} />
          <p className="text-xs text-ink2">{text('Weekly settlement — see your statement any time in the dashboard.', 'تُسوّى المستحقات كل أحد. يمكنك مراجعة كشف الحساب من لوحة التحكم.')}</p>
        </section>
      )}

      {step === 4 && (
        <section className="flex flex-col gap-3">
          <div className="rounded-xl border border-line p-4 text-sm">
            <p className="font-bold text-ink">{draft.name}</p>
            <p className="text-ink2">{draft.zone} · {draft.phone}</p>
            <PartnerOverview />
          </div>
          <label className="flex items-start gap-2 text-sm text-ink2">
            <input type="checkbox" checked={draft.termsAccepted}
              onChange={(e) => set({ termsAccepted: e.target.checked })} />
            <span>
              {text('I accept the', 'أوافق على')} <a className="font-medium text-accent hover:underline" href="https://sharmeats.online/partner-terms" target="_blank" rel="noopener noreferrer">{text('partner terms','شروط الشركاء')}</a> {text('on behalf of this business.', 'نيابةً عن المطعم.')}
            </span>
          </label>
        </section>
      )}

      {error && <p className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}

      <div className="flex justify-between">
        <button type="button" className="rounded-xl border border-line px-4 py-3 text-ink2 disabled:opacity-40"
          disabled={step === 1 || busy} onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3) : s))}>
          {text('Back', 'رجوع')}
        </button>
        {step < 4 ? (
          <button type="button" className="rounded-xl bg-accent px-6 py-3 font-semibold text-white" onClick={next}>
            {text('Continue', 'متابعة')}
          </button>
        ) : (
          <button type="button" className="rounded-xl bg-accent px-6 py-3 font-semibold text-white disabled:opacity-50"
            disabled={busy} onClick={submit}>
            {busy ? text('Submitting…', 'جارٍ التقديم…') : text('Submit application', 'إرسال الطلب')}
          </button>
        )}
      </div>
    </MerchantApplication>
  );
}
