'use client';

import { useMerchantLanguage } from '../MerchantLanguage';
import { PartnerOverview } from './PartnerOverview';
import { MerchantApplication } from '../MerchantShell';

import { safeDisplayError } from '@/lib/displayError';

/**
 * 5-step onboarding wizard. Draft lives in localStorage (survives refresh);
 * the DB is touched exactly once, at final submit (apply_as_restaurant).
 */
import { useEffect, useMemo, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { applyAsRestaurant } from '@/lib/onboarding';
import { readZoneCentre } from '@/lib/mapLocation';
import { LocationPicker } from './LocationPicker';
import { MenuFiles, MenuSummary } from './MenuFiles';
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

interface Zone { id: string; name_en: string; name_ar: string | null; centroid?: unknown }
const AREA_LOAD_TIMEOUT_MS = 12_000;

export function Wizard({ onSubmitted }: { onSubmitted: () => void }) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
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
  const [menuSent, setMenuSent] = useState(false);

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
    const controller = new AbortController();
    setZones(null);
    setZonesFailed(false);
    // Some mobile connections leave the request pending. Show the existing
    // retry action even if the transport never settles after cancellation.
    const deadline = setTimeout(() => {
      controller.abort();
      setZonesFailed(true);
    }, AREA_LOAD_TIMEOUT_MS);
    async function loadZones() {
      try {
        const { data, error } = await supabase.from('zones').select('id,name_en,name_ar,centroid')
          .eq('is_active', true).abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (error || !Array.isArray(data)) { setZonesFailed(true); return; }
        setZones((data as Zone[]).sort((a, b) => a.name_en.localeCompare(b.name_en)));
      } catch {
        if (!controller.signal.aborted) setZonesFailed(true);
      } finally {
        clearTimeout(deadline);
      }
    }
    void loadZones();
    return () => {
      clearTimeout(deadline);
      controller.abort();
    };
  }, [supabase, zoneAttempt]);

  const zone = zones?.find(z => z.id === draft.zone);
  const zoneAvailable = zone !== undefined;
  const areaCentre = useMemo(() => readZoneCentre(zone?.centroid), [zone?.centroid]);

  const pin = useMemo(() => (draft.lat !== null && draft.lng !== null ? { lat: draft.lat, lng: draft.lng } : null), [draft.lat, draft.lng]);

  const set = (patch: Partial<WizardDraft>) => {
    setError(null); // The owner is fixing it; a stale warning reads as a new one.
    setDraft((d) => ({ ...d, ...patch }));
  };

  function next() {
    if (step === 2 && !zoneAvailable) {
      setError(text('Pick your area first.', 'اختر منطقتك أولًا.'));
      return;
    }
    const problem = validateStep(step, draft);
    if (problem) return setError(text(problem, [
      '', 'أدخل اسم المطعم ورقم الهاتف.', 'اختر المنطقة، ثم اكتب عنوان المطعم أو ضع الدبوس على الخريطة.',
      'راجع اسم صاحب الحساب وبيانات التحويل البنكي أو المحفظة.', '', 'وافق على شروط الشركاء لإرسال الطلب.',
    ][step]));
    setError(null);
    setStep((s) => (s < 5 ? ((s + 1) as 2 | 3 | 4 | 5) : s));
  }

  async function submit() {
    const invalidStep = ([1, 2, 3, 4, 5] as const).find(s => validateStep(s, draft));
    if (invalidStep !== undefined) {
      setStep(invalidStep);
      return setError(text('Check the required details before submitting.', 'راجع البيانات المطلوبة قبل إرسال الطلب.'));
    }
    if (!zoneAvailable) {
      setStep(2);
      return setError(text('Pick your area first.', 'اختر منطقتك أولًا.'));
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
          INVALID_PHONE: text('Go back and check the contact phone number.', 'ارجع وراجع رقم التواصل.'),
          NOT_ELIGIBLE: text('Confirm your business email and resolve any pending claim.', 'أكّد بريدك وأنهِ أي طلب إدارة معلّق.'),
          PAYOUT_REQUIRED: text('Check the holder and Egyptian IBAN or mobile wallet.', 'راجع اسم صاحب الحساب ورقم الحساب الدولي المصري أو المحفظة.'),
          ZONE_NOT_SERVED: text('We do not deliver in that area yet. Go back and pick the closest one.', 'لا نوصّل إلى هذه المنطقة بعد. ارجع واختر الأقرب.'),
          GEO_OUT_OF_AREA: text('The pin is outside Sharm el-Sheikh. Go back and move it to your restaurant.', 'الدبوس خارج شرم الشيخ. ارجع وضعه على مطعمك.'),
          LOCATION_REQUIRED: text('Go back and add your address, or put the pin on the map.', 'ارجع واكتب عنوان المطعم أو ضع الدبوس على الخريطة.'),
        },
      }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">{text('Tell us about your restaurant', 'عرّفنا بمطعمك')}</h1>
      <p className="text-sm text-ink2">{text(`Step ${step} of 5`, `الخطوة ${'١٢٣٤٥'[step - 1]} من ٥`)}</p>
      <progress aria-label={text('Application progress','تقدم الطلب')} max={5} value={step} />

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
          <label className="flex items-center gap-2 text-sm text-ink2">
            <input type="checkbox" checked={draft.isOpen24h}
              onChange={(e) => set({ isOpen24h: e.target.checked })} />
            {text('Open 24 hours', 'يعمل على مدار الساعة')}
          </label>
        </section>
      )}

      {step === 2 && (
        <section className="flex flex-col gap-3">
          <label htmlFor="delivery-zone" className="text-sm font-medium text-ink2">{text('Area', 'المنطقة')}</label>
          <select id="delivery-zone" className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
            value={zoneAvailable ? draft.zone : ''} disabled={zones === null || zones.length === 0}
            onChange={(e) => set({ zone: e.target.value })}>
            <option value="">{text('Choose your area…', 'اختر المنطقة…')}</option>
            {(zones ?? []).map((z) => <option key={z.id} value={z.id}>{text(z.name_en, z.name_ar || z.name_en)}</option>)}
          </select>
          {zones === null && !zonesFailed && <p role="status" className="text-sm text-ink2">{text('Loading areas…', 'جارٍ تحميل المناطق…')}</p>}
          {(zonesFailed || zones?.length === 0) && (
            <div role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">
              <p>{text('The areas could not be loaded. Please retry before continuing.', 'تعذّر تحميل المناطق. حاول مجددًا قبل المتابعة.')}</p>
              <button type="button" className="mt-2 font-semibold underline" onClick={() => setZoneAttempt(n => n + 1)}>
                {text('Reload areas', 'إعادة تحميل المناطق')}
              </button>
            </div>
          )}
          <label htmlFor="restaurant-address" className="text-sm font-medium text-ink2">{text('Address', 'العنوان')}</label>
          <input id="restaurant-address" autoComplete="street-address" maxLength={300} className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
            placeholder={text('Street, building or landmark', 'الشارع أو المبنى أو علامة مميزة')}
            value={draft.address} onChange={(e) => set({ address: e.target.value })} />
          <h2 className="mt-2 text-sm font-medium text-ink2">{text('Pin on the map, so riders find you', 'الدبوس على الخريطة ليصل إليك المندوب')}</h2>
          <LocationPicker value={pin} start={areaCentre} onChange={(point) => set({ lat: point?.lat ?? null, lng: point?.lng ?? null })} />
          {!pin && <p className="text-sm text-ink2">{text(
            'No pin yet? Write the address and continue. You can add the pin later, and customers will not see the restaurant until it is there.',
            'لم تضع الدبوس؟ اكتب العنوان وتابع. يمكنك إضافته لاحقًا، ولن يظهر المطعم للعملاء قبل ذلك.')}</p>}
        </section>
      )}

      {step === 3 && (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            {(['wallet', 'bank', 'later'] as const).map((m) => (
              <button key={m} type="button"
                className={`rounded-xl border border-line px-4 py-2 font-semibold ${draft.payoutMethod === m ? 'bg-ink text-white' : 'text-ink2'}`}
                onClick={() => set({ payoutMethod: m })}>
                {m === 'bank' ? text('Bank transfer', 'تحويل بنكي') : m === 'wallet' ? text('Mobile wallet', 'محفظة موبايل') : text('Add later', 'أضفها لاحقًا')}
              </button>
            ))}
          </div>
          {draft.payoutMethod === 'later' ? (
            <p className="text-sm text-ink2">{text('Send your application now and add these on the next page. We need them before your restaurant can open.', 'أرسل طلبك الآن وأضفها في الصفحة التالية. نحتاجها قبل فتح مطعمك.')}</p>
          ) : draft.payoutMethod === 'bank' ? (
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
          {draft.payoutMethod !== 'later' && <input className="rounded-xl border border-line px-4 py-3 outline-none focus:border-accent" placeholder={text('Account holder name', 'اسم صاحب الحساب')} aria-label={text('Account holder name', 'اسم صاحب الحساب')}
            value={draft.payoutHolder} onChange={(e) => set({ payoutHolder: e.target.value })} />}
          <p className="text-xs text-ink2">{text('Weekly settlement — see your statement any time in the dashboard.', 'تُسوّى المستحقات كل أحد. يمكنك مراجعة كشف الحساب من لوحة التحكم.')}</p>
        </section>
      )}

      {step === 4 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-bold text-ink">{text('Send us your menu', 'أرسل لنا قائمة الطعام')}</h2>
          <p className="text-sm text-ink2">{text('Photos or a PDF, as you have it. We make the dishes from it and check every price before customers see them. You can also do this later.',
            'صور أو ملف PDF كما هو عندك. نضيف الأصناف منه ونراجع كل سعر قبل أن يراها العملاء. يمكنك أيضًا إرسالها لاحقًا.')}</p>
          <MenuFiles restaurantId={null} onWaiting={(received, onTheWay) => setMenuSent(received + onTheWay > 0)} />
        </section>
      )}

      {step === 5 && (
        <section className="flex flex-col gap-3">
          <div className="rounded-xl border border-line p-4 text-sm">
            <p className="font-bold text-ink">{draft.name}</p>
            <p className="text-ink2">{zone && text(zone.name_en, zone.name_ar || zone.name_en)}{zone && draft.address && ' · '}<bdi>{draft.address}</bdi></p>
            <p className="text-ink2"><bdi dir="ltr">{draft.phone}</bdi></p>
            <p className="text-ink2">{pin ? text('Map pin set', 'تم وضع الدبوس على الخريطة') : text('Map pin still to add', 'الدبوس على الخريطة لم يُضف بعد')}</p>
            <p className="text-ink2"><MenuSummary /></p>
            <PartnerOverview />
          </div>
          <label className="flex items-start gap-2 text-sm text-ink2">
            <input type="checkbox" checked={draft.termsAccepted}
              onChange={(e) => set({ termsAccepted: e.target.checked })} />
            <span>
              {text('I accept the', 'أوافق على')} <a className="font-medium text-accent hover:underline" href="https://sharmeats.online/partner-terms" target="_blank" rel="noopener noreferrer">{text('partner terms','شروط الشركاء')}</a> {text('on behalf of this business.', 'نيابةً عن المطعم. الشروط مكتوبة بالإنجليزية.')}
            </span>
          </label>
        </section>
      )}

      {error && <p className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}

      <div className="flex justify-between">
        <button type="button" className="rounded-xl border border-line px-4 py-3 text-ink2 disabled:opacity-40"
          disabled={step === 1 || busy} onClick={() => setStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3 | 4) : s))}>
          {text('Back', 'رجوع')}
        </button>
        {step < 5 ? (
          <button type="button" className="rounded-xl bg-accent px-6 py-3 font-semibold text-white" onClick={next}>
            {step === 4 && !menuSent ? text('Skip for now', 'تخطَّ الآن') : text('Continue', 'متابعة')}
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
