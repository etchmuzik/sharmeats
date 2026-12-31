'use client';

/**
 * What a signed-in account with no restaurant sees.
 *
 * Most Sharm restaurants are already listed (added by the team, hidden, with no
 * owner). So the first question is "find your restaurant": the owner claims the
 * ready listing and an admin approves it. Only if it is not listed do they fill
 * in the full application (Wizard), which creates a new restaurant.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import {
  type ClaimForm, type ClaimableRestaurant, type MyClaim,
  claimErrorToCopy, claimView, emptyClaimForm, listClaimableRestaurants, loadMyClaim,
  requestRestaurantClaim, validateClaimForm, withdrawRestaurantClaim,
} from '@/lib/claims';
import { MerchantApplication } from '../MerchantShell';
import { useMerchantLanguage } from '../MerchantLanguage';
import { PartnerOverview } from './PartnerOverview';
import { ClaimEvidence } from './ClaimEvidence';
import { MenuFiles } from './MenuFiles';
import { Wizard } from './Wizard';

type Step =
  | { name: 'loading' }
  | { name: 'error' }
  | { name: 'start'; claim: MyClaim | null }
  | { name: 'search' }
  | { name: 'details'; restaurant: ClaimableRestaurant }
  | { name: 'pending'; claim: MyClaim }
  | { name: 'new' };

const field = 'w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-accent';

export function Join({ onLinked }: { onLinked: () => void }) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [step, setStep] = useState<Step>({ name: 'loading' });
  // The parent passes a fresh callback each render; keep the poll stable.
  const linked = useRef(onLinked);
  useEffect(() => { linked.current = onLinked; }, [onLinked]);

  const refresh = useCallback(async () => {
    try {
      const claim = await loadMyClaim(supabase);
      if (claim?.status === 'approved') { linked.current(); return; }
      const view = claimView(claim);
      if (view === 'pending' && claim) setStep({ name: 'pending', claim });
      else setStep({ name: 'start', claim: view === 'rejected' ? claim : null });
    } catch {
      setStep({ name: 'error' });
    }
  }, [supabase]);

  useEffect(() => { void refresh(); }, [refresh]);

  // While a claim waits, check every 30 s so approval opens the dashboard.
  useEffect(() => {
    if (step.name !== 'pending') return;
    const t = setInterval(() => { void refresh(); }, 30_000);
    return () => clearInterval(t);
  }, [step.name, refresh]);

  if (step.name === 'loading') {
    return <MerchantApplication signOut><p className="text-ink2" role="status">{text("Loading…", "جارٍ التحميل…")}</p></MerchantApplication>;
  }
  if (step.name === 'error') {
    return (
      <MerchantApplication signOut>
        <h1 className="text-2xl font-extrabold text-ink">{text('We could not load your account', 'تعذّر تحميل حسابك')}</h1>
        <button type="button" className="rounded-xl bg-accent px-4 py-3 font-semibold text-white"
          onClick={() => { setStep({ name: 'loading' }); void refresh(); }}>{text("Try again", "حاول مرة أخرى")}</button>
      </MerchantApplication>
    );
  }
  if (step.name === 'new') return <Wizard onSubmitted={onLinked} />;
  if (step.name === 'pending') return <ClaimPending claim={step.claim} onWithdrawn={() => void refresh()} />;
  if (step.name === 'search') {
    return <ClaimSearch onPick={(r) => setStep({ name: 'details', restaurant: r })}
      onNotListed={() => setStep({ name: 'new' })} />;
  }
  if (step.name === 'details') {
    return <ClaimDetails restaurant={step.restaurant} onBack={() => setStep({ name: 'search' })}
      onSent={() => void refresh()} />;
  }

  const rejected = step.claim;
  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">{text("Is your restaurant already on Sharm Eats?", "هل مطعمك مسجّل بالفعل في شرم إيتس؟")}</h1>
      <p className="text-sm text-ink2">
        {text('Search first to avoid a duplicate. We check that you run the restaurant, and your payout details, before giving you access.', 'ابحث أولًا لتجنّب تكرار المطعم. نتأكد من أنك تدير المطعم ونراجع بيانات الاستلام قبل منحك حق الإدارة.')}
      </p>
      {rejected && (
        <div className="rounded-xl border border-red bg-redsoft p-4 text-sm" role="alert">
          <p className="font-bold text-red">{text(`Your claim for ${rejected.restaurant_name} was not approved.`, `لم تتم الموافقة على طلب إدارة ${rejected.restaurant_name}.`)}</p>
          {rejected.decision_reason && <p className="mt-1">{rejected.decision_reason}</p>}
        </div>
      )}
      <button type="button" className="rounded-xl bg-accent px-4 py-3 font-semibold text-white"
        onClick={() => setStep({ name: 'search' })}>{text("Find my restaurant", "ابحث عن مطعمي")}</button>
      <button type="button" className="rounded-xl border border-line px-4 py-3 font-semibold text-ink"
        onClick={() => setStep({ name: 'new' })}>{text("My restaurant isn't listed", "مطعمي غير موجود")}</button>
    </MerchantApplication>
  );
}

function ClaimSearch({ onPick, onNotListed }: {
  onPick: (r: ClaimableRestaurant) => void;
  onNotListed: () => void;
}) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ClaimableRestaurant[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const rows = await listClaimableRestaurants(supabase, query);
        if (!cancelled) { setResults(rows); setError(null); }
      } catch (e: unknown) {
        if (!cancelled) setError(text(claimErrorToCopy(e instanceof Error ? e.message : ''), 'تعذّر إكمال الطلب. راجع بياناتك وتأكد من تأكيد بريدك ثم حاول مرة أخرى.'));
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [supabase, query, text]);

  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">{text("Find your restaurant", "ابحث عن مطعمك")}</h1>
      <label htmlFor="claim-search" className="text-sm font-medium text-ink2">{text("Restaurant name, street or area", "اسم المطعم أو الشارع أو المنطقة")}</label>
      <input id="claim-search" type="search" className={field} value={query} autoComplete="off"
        placeholder={text('e.g. Fish Mart', 'مثلاً اسم المطعم')} onChange={(e) => setQuery(e.target.value)} />
      {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
      {results === null && !error && <p className="text-sm text-ink2" role="status">{text("Searching…", "جارٍ البحث…")}</p>}
      {results !== null && results.length === 0 && (
        <p className="text-sm text-ink2">{text("No unclaimed restaurant matches that name.", "لا يوجد مطعم متاح بهذا الاسم.")}</p>
      )}
      {results !== null && results.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label={text('Restaurants you can claim','مطاعم متاحة لتقديم الطلب')}>
          {results.map((r) => (
            <li key={r.restaurant_id}>
              <button type="button" onClick={() => onPick(r)}
                className="w-full rounded-xl border border-line p-4 text-start hover:border-accent">
                <span className="block font-bold text-ink">{r.name}</span>
                <span className="block text-sm text-ink2">
                  {[text(r.zone_name ?? r.zone, r.zone_name_ar ?? r.zone_name ?? r.zone), r.address, r.cuisine_label].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="rounded-xl border border-line px-4 py-3 font-semibold text-ink"
        onClick={onNotListed}>{text("My restaurant isn't listed", "مطعمي غير موجود")}</button>
    </MerchantApplication>
  );
}

function ClaimDetails({ restaurant, onBack, onSent }: {
  restaurant: ClaimableRestaurant;
  onBack: () => void;
  onSent: () => void;
}) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [form, setForm] = useState<ClaimForm>(emptyClaimForm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<ClaimForm>) => setForm((f) => ({ ...f, ...patch }));

  async function submit() {
    const problem = validateClaimForm(form);
    if (problem) { setError(text(problem, 'اكتب اسمك ورقم موبايل مصري صحيحًا ووافق على شروط الشركاء.')); return; }
    setBusy(true);
    setError(null);
    try {
      await requestRestaurantClaim(supabase, restaurant.restaurant_id, form);
      onSent();
    } catch (e: unknown) {
      setError(text(claimErrorToCopy(e instanceof Error ? e.message : ''), 'تعذّر إكمال الطلب. راجع بياناتك وتأكد من تأكيد بريدك ثم حاول مرة أخرى.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">{text(`Claim ${restaurant.name}`, `طلب إدارة ${restaurant.name}`)}</h1>
      <p className="text-sm text-ink2">
        {[text(restaurant.zone_name ?? restaurant.zone, restaurant.zone_name_ar ?? restaurant.zone_name ?? restaurant.zone), restaurant.address].filter(Boolean).join(' · ')}
      </p>
      <p className="text-sm text-ink2">
        {text('We check with the restaurant that you run it. Then you continue here. Do not put private documents or banking details in the note.', 'نتأكد مع المطعم من أنك تديره، ثم تكمل من هنا. لا تكتب معلومات بنكية أو بيانات مستندات خاصة في الملاحظات.')}
      </p>
      <form className="merchant-fields flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
        <label htmlFor="claim-name" className="text-sm font-medium text-ink2">{text("Your full name", "الاسم بالكامل")}</label>
        <input id="claim-name" className={field} value={form.contactName} autoComplete="name"
          onChange={(e) => set({ contactName: e.target.value })} />
        <label htmlFor="claim-phone" className="text-sm font-medium text-ink2">{text("Your phone (+20…)", "رقم هاتفك (‎+20…)")}</label>
        <input id="claim-phone" type="tel" className={field} value={form.contactPhone} autoComplete="tel"
          onChange={(e) => set({ contactPhone: e.target.value })} />
        <fieldset className="flex gap-4 text-sm text-ink2">
          <legend className="mb-1 font-medium">{text("Your role", "صفتك")}</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="claim-role" checked={form.role === 'owner'} onChange={() => set({ role: 'owner' })} />
            {text('Owner','مالك')}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="claim-role" checked={form.role === 'manager'} onChange={() => set({ role: 'manager' })} />
            {text('Manager','مدير')}
          </label>
        </fieldset>
        <label htmlFor="claim-note" className="text-sm font-medium text-ink2">{text("Anything that helps us confirm it's you (optional)", "ملاحظات تساعدنا في التحقق (اختياري)")}</label>
        <textarea id="claim-note" className={field} value={form.note} maxLength={500}
          onChange={(e) => set({ note: e.target.value })} />
        <PartnerOverview />
        <label className="flex items-start gap-2 text-sm text-ink2">
          <input type="checkbox" checked={form.termsAccepted} onChange={(e) => set({ termsAccepted: e.target.checked })} />
          <span>
            {text('I accept the', 'أوافق على')} <a className="font-medium text-accent hover:underline" href="https://sharmeats.online/partner-terms"
              target="_blank" rel="noopener noreferrer">{text('partner terms','شروط الشركاء')}</a> {text('on behalf of this business.', 'نيابةً عن المطعم. الشروط مكتوبة بالإنجليزية.')}
          </span>
        </label>
        {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
        <div className="flex justify-between gap-3">
          <button type="button" className="rounded-xl border border-line px-4 py-3 font-semibold text-ink" onClick={onBack}>{text("Back", "رجوع")}</button>
          <button type="submit" disabled={busy} className="rounded-xl bg-accent px-4 py-3 font-semibold text-white disabled:opacity-50">
            {busy ? text('Sending…', 'جارٍ الإرسال…') : text('Send claim', 'إرسال الطلب')}
          </button>
        </div>
      </form>
    </MerchantApplication>
  );
}

function ClaimPending({ claim, onWithdrawn }: { claim: MyClaim; onWithdrawn: () => void }) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function withdraw() {
    if (!window.confirm(text(`Withdraw your claim for ${claim.restaurant_name}?`, `هل تريد سحب طلب إدارة ${claim.restaurant_name}؟`))) return;
    setBusy(true);
    setError(null);
    try {
      await withdrawRestaurantClaim(supabase, claim.claim_id);
      onWithdrawn();
    } catch (e: unknown) {
      setError(text(claimErrorToCopy(e instanceof Error ? e.message : ''), 'تعذّر إكمال الطلب. راجع بياناتك وتأكد من تأكيد بريدك ثم حاول مرة أخرى.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <MerchantApplication signOut>
      <h1 className="text-2xl font-extrabold text-ink">{text(`Your claim for ${claim.restaurant_name} is being checked`, `جارٍ مراجعة طلب إدارة ${claim.restaurant_name}`)}</h1>
      <p className="text-sm text-ink2">
        {text('Have your priced menu ready for the team. This page updates as your review progresses. Approval keeps the listing hidden and closed until publication and your separate opening action.', 'جهّز قائمة الطعام بالأسعار لفريقنا. تتحدّث الصفحة تلقائيًا أثناء المراجعة. بعد الموافقة يظل المطعم مخفيًا ومغلقًا حتى ينشره الفريق وتفتحه بنفسك.')}
      </p>
      <ClaimEvidence claim={claim} />
      <section className="space-y-3 rounded-xl border border-line p-4 text-sm">
        <h2 className="font-bold">{text('Send us your menu', 'أرسل لنا قائمة الطعام')}</h2>
        <p className="text-ink2">{text('Photos or a PDF, as you have it. We make the dishes from it and check every price.', 'صور أو ملف PDF كما هو عندك. نضيف الأصناف منه ونراجع كل سعر.')}</p>
        <MenuFiles restaurantId={null} />
      </section>
      {error && <p role="alert" className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
      <button type="button" disabled={busy} onClick={() => void withdraw()}
        className="rounded-xl border border-line px-4 py-3 font-semibold text-ink disabled:opacity-50">
        {busy ? text('Withdrawing…', 'جارٍ السحب…') : text('Withdraw claim', 'سحب الطلب')}
      </button>
    </MerchantApplication>
  );
}
