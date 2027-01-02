'use client';

import { safeDisplayError } from '@/lib/displayError';

/**
 * The merchant's home while their application is under review (submitted) or
 * after a rejection. Checklist: submitted ✓ → terms → payout → menu, and the
 * three KYC docs while that setting is on (migration 329); extra otherwise
 * (ops-seeded) → go-live. Doc statuses refetch on upload and every 30s (cheap poll — the page
 * is only ever open pre-launch, realtime channel not worth it here).
 */
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { MERCHANT_TERMS_VERSION, type StaffOnboardingRow } from '@/lib/onboarding';
import { branchLabel } from '@/lib/brands';
import { isManagerPlus } from '@/lib/capabilities';
import { type KycDocument, listMyKycDocuments, papersFor } from '@/lib/kyc';
import { useMerchantLanguage } from '../MerchantLanguage';
import { MerchantApplication } from '../MerchantShell';
import { inSharm, type MapPoint } from '@/lib/mapLocation';
import { LocationPicker } from './LocationPicker';
import { MenuFiles } from './MenuFiles';
import { MenuReading } from './MenuReading';
import { type PayoutArgs, PayoutForm } from './PayoutForm';
import { PaperRows, latestPapers, usePaperUpload } from './BusinessPapers';

interface Checklist { terms_accepted?: boolean; payout_ready?: boolean; priced_items?: number; location_set?: boolean; docs_required?: boolean; service?: string; docs_decided?: boolean; required_docs?: string[]; unreviewed_products?: number; reviewed_off_sale?: number; opens_itself?: boolean; dishes_needed?: number; options_sold_out?: number }

export function ApplicationStatus({
  staff, phase, navigation,
}: { staff: StaffOnboardingRow & { staff_role: string }; phase: 'submitted' | 'rejected'; navigation?: React.ReactNode }) {
  const { text } = useMerchantLanguage();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const [docs, setDocs] = useState<KycDocument[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // null while unknown; only an explicit false shows the terms step.
  const [termsAccepted, setTermsAccepted] = useState<boolean | null>(null);
  const [termsTicked, setTermsTicked] = useState(false);
  const [accepting, setAccepting] = useState(false);
  // null until the checklist loads, so no step is shown as missing by mistake.
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  // The membership is scoped to this branch. Being an owner elsewhere conveys no rights here.
  const canAcceptTerms = isManagerPlus(staff.staff_role);
  const isOwner = staff.staff_role === 'owner';
  const companyPickup = staff.restaurants.merchant_type === 'own_brand'
    && (staff.restaurants.vertical_id === 'grocery' || staff.restaurants.vertical_id === 'pharmacy');
  const [savingPayout, setSavingPayout] = useState(false);
  const [pin, setPin] = useState<MapPoint | null>(null);
  const [savingPin, setSavingPin] = useState(false);
  const [menuFiles, setMenuFiles] = useState(0);
  // Dishes read from the menu that the owner has not confirmed yet.
  const [toConfirm, setToConfirm] = useState(0);

  const refresh = useCallback(async () => {
    try {
      setDocs(await listMyKycDocuments(supabase, staff.restaurant_id));
      const steps = await supabase.rpc('partner_onboarding_checklist', { p_restaurant_id: staff.restaurant_id });
      if (!steps.error) {
        const next = (steps.data ?? {}) as Checklist;
        setChecklist(next);
        setTermsAccepted(next.terms_accepted === true);
      }
      // Auto-advance: when admin approves (or the status otherwise leaves
      // submitted/rejected), reload so the root page re-routes to the dashboard.
      const { data } = await supabase
        .from('restaurants')
        .select('onboarding_status')
        .eq('id', staff.restaurant_id)
        .single();
      const s = (data as { onboarding_status: string } | null)?.onboarding_status;
      if (s && s !== 'submitted' && s !== 'rejected') window.location.reload();
    } catch {
      setError(text('Could not load your documents — pull to refresh or try again shortly.', 'تعذّر تحميل المستندات. حدّث الصفحة أو حاول لاحقًا.'));
    }
  }, [supabase, staff.restaurant_id, text]);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  const { uploading, pick: onPick } = usePaperUpload(staff.restaurant_id, refresh, setError);
  const latestByType = latestPapers(docs ?? []);
  // Only the database can say that papers are not needed.
  const papersNeeded = checklist?.docs_required !== false;
  const paperTypes = papersFor(checklist);
  const approvedCount = paperTypes
    .filter((t) => latestByType.get(t.key)?.status === 'approved').length;

  // Only list actions this branch member can take.
  const yours: string[] = [];
  if (canAcceptTerms && termsAccepted === false) yours.push(text('accept the partner terms', 'الموافقة على شروط الشركاء'));
  if (checklist?.location_set === false) yours.push(text('put the pin on the map', 'وضع الدبوس على الخريطة'));
  if (isOwner && !companyPickup && checklist?.payout_ready === false) yours.push(text('add your payout details', 'إضافة بيانات استلام المستحقات'));
  const docsToSend = paperTypes.filter((t) => { const d = latestByType.get(t.key); return !d || d.status === 'rejected'; }).length;
  if (papersNeeded && docs !== null && docsToSend > 0) yours.push(text(`send ${docsToSend} document ${docsToSend === 1 ? 'photo' : 'photos'}`, `إرسال صور المستندات (المتبقي ${docsToSend})`));
  // Once the menu file is here, making the dishes is the team's turn.
  const toSell = checklist?.reviewed_off_sale ?? 0, toRestock = checklist?.options_sold_out ?? 0;
  if (toSell > 0) yours.push(text(`check stock for ${toSell} reviewed ${toSell === 1 ? 'product' : 'products'}`, `تحقق من مخزون المنتجات التي راجعناها (العدد ${toSell.toLocaleString('ar-EG')})`));
  if (toRestock > 0) yours.push(text(`restock the required choices of ${toRestock} ${toRestock === 1 ? 'product' : 'products'}`, `إتاحة الاختيارات المطلوبة للمنتجات (العدد ${toRestock.toLocaleString('ar-EG')})`));
  // Products that wait for our review are not the owner's to do.
  const written = toSell + toRestock + (checklist?.unreviewed_products ?? 0) > 0;
  if (checklist && (checklist.priced_items ?? 0) < 1 && menuFiles === 0 && !written && !toConfirm) {
    yours.push(companyPickup ? text('check branch inventory', 'تحقق من مخزون الفرع') : text('send your menu', 'إرسال قائمة الطعام'));
  }
  // A restaurant that opens by itself needs a few dishes first. The database counts them.
  const opensItself = checklist?.opens_itself === true;
  const more = (checklist?.dishes_needed ?? 0) - (checklist?.priced_items ?? 0);
  if (toConfirm > 0) yours.push(text('check the prices of your dishes and confirm them', 'مراجعة أسعار أصنافك وتأكيدها'));
  else if (more > 0 && (checklist?.priced_items ?? 0) > 0 && menuFiles === 0) yours.push(text(`add ${more} more ${more === 1 ? 'dish' : 'dishes'} with a price`, `إضافة أصناف أخرى بأسعارها (المتبقي ${more.toLocaleString('ar-EG')})`));

  async function acceptTerms() {
    if (!canAcceptTerms || !termsTicked) return;
    setAccepting(true);
    setError(null);
    const { error: e } = await supabase.rpc('accept_partner_terms', {
      p_restaurant_id: staff.restaurant_id, p_terms_version: MERCHANT_TERMS_VERSION,
    });
    setAccepting(false);
    if (e) {
      setError(safeDisplayError(e, { fallback: text('Could not record your acceptance. Try again.', 'تعذّر تسجيل موافقتك. حاول مرة أخرى.') }));
      return;
    }
    setTermsAccepted(true);
  }

  async function sendPayout(payout: PayoutArgs): Promise<boolean> {
    if (!isOwner || companyPickup) return false;
    setSavingPayout(true);
    setError(null);
    const { error: e } = await supabase.rpc('submit_partner_payout', { p_restaurant_id: staff.restaurant_id, ...payout });
    setSavingPayout(false);
    if (e) {
      setError(e.message.includes('PAYOUT_REQUIRED')
        ? text('Check the account holder and the wallet number or IBAN, then try again.', 'راجع اسم صاحب الحساب ورقم المحفظة أو الحساب الدولي ثم حاول مرة أخرى.')
        : text('Could not save the payout details. Refresh the page and try again.', 'تعذّر حفظ بيانات الاستلام. حدّث الصفحة وحاول مرة أخرى.'));
      return false;
    }
    await refresh();
    return true;
  }

  async function savePin() {
    if (!pin || !inSharm(pin)) return;
    setSavingPin(true);
    setError(null);
    const { error: e } = await supabase.rpc('set_restaurant_location', {
      p_restaurant_id: staff.restaurant_id, p_lat: pin.lat, p_lng: pin.lng,
    });
    setSavingPin(false);
    if (e) {
      setError(text('Could not save the location. Check your connection and try again.', 'تعذّر حفظ الموقع. راجع الاتصال وحاول مرة أخرى.'));
      return;
    }
    await refresh();
  }

  return (
    <MerchantApplication signOut>
      {navigation}
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-extrabold" dir="auto">{branchLabel(staff.restaurants)}</h1>
      </div>

      {phase === 'rejected' && (
        <div className="rounded-xl border border-red bg-redsoft p-4 text-sm">
          <p className="font-bold text-red">{text('Your application was not approved.', 'لم تتم الموافقة على طلبك.')}</p>
          <p className="mt-1">{staff.restaurants.onboarding_rejection_reason ?? text('Contact support for details.', 'تواصل مع الدعم للتفاصيل.')}</p>
          <p className="mt-2 text-ink2">{papersNeeded
            ? text('Fix the documents below and our team will take another look, or email partners@sharmeats.online.', 'حدّث المستندات أدناه ليعيد الفريق مراجعتها أو راسل partners@sharmeats.online.')
            : text('Fix this below and our team will take another look, or email partners@sharmeats.online.', 'عدّل المطلوب أدناه ليعيد الفريق المراجعة أو راسل partners@sharmeats.online.')}</p>
        </div>
      )}

      {checklist && docs !== null && (yours.length > 0 ||
        (phase === 'submitted' && termsAccepted && checklist.payout_ready === true)) && (
        <div role="status" className="rounded-xl border border-line bg-white p-4 text-sm">
          <p className="font-bold">{yours.length
            ? text('Your next steps', 'خطواتك التالية')
            : opensItself && more <= 0 ? text('Everything is in. Your restaurant opens by itself.', 'وصلنا كل شيء. سيظهر مطعمك تلقائيًا.')
              : text('Everything is in. It is our turn now.', 'وصلنا كل شيء. الدور علينا الآن.')}</p>
          <p className="mt-1 text-ink2">{yours.length
            ? yours.join(text(', ', '، ')) + '.'
            : opensItself && more <= 0
              ? text('Customers see it about half an hour after your last menu change. It stays closed until you choose Open for orders.', 'يراه العملاء بعد نحو نصف ساعة من آخر تعديل في القائمة، ويبقى مغلقًا حتى تختار «افتح لاستقبال الطلبات».')
            : staff.restaurants.is_active
              ? text('Customers already see your restaurant as closed. We check your details, then you can open for orders. This page updates by itself.', 'يرى العملاء مطعمك مغلقًا بالفعل. نراجع بياناتك ثم يمكنك فتحه لاستقبال الطلبات. هذه الصفحة تتحدّث تلقائيًا.')
            : papersNeeded
              ? text('We check your documents and menu, then your restaurant appears as closed. This page updates by itself.', 'نراجع المستندات والقائمة، ثم يظهر مطعمك مغلقًا. هذه الصفحة تتحدّث تلقائيًا.')
              : text('We check your details and menu, then your restaurant appears as closed. This page updates by itself.', 'نراجع بياناتك والقائمة، ثم يظهر مطعمك مغلقًا. هذه الصفحة تتحدّث تلقائيًا.')}</p>
        </div>
      )}

      <ol className="flex flex-col gap-3">
        <li className="rounded-xl border border-line p-4 text-sm">
          <span className="font-bold">{text('Application submitted.', 'تم تقديم الطلب.')}</span>
        </li>

        {termsAccepted === false && !canAcceptTerms && (
          <li className="rounded-xl border border-line p-4 text-sm">
            {text('An owner or manager must accept the partner terms for this branch.', 'على المالك أو المدير الموافقة على شروط الشركاء لهذا الفرع.')}
          </li>
        )}
        {termsAccepted === false && canAcceptTerms && (
          <li className="rounded-xl border border-accent p-4 text-sm">
            <p className="font-bold">{text('Accept the partner terms', 'الموافقة على شروط الشركاء')}</p>
            <label className="mt-2 flex items-start gap-2 text-ink2">
              <input type="checkbox" checked={termsTicked} onChange={(e) => setTermsTicked(e.target.checked)} />
              <span>
                {text('I accept the', 'أوافق على')} <a className="font-medium text-accent hover:underline" href="https://sharmeats.online/partner-terms"
                  target="_blank" rel="noopener noreferrer">{text('partner terms', 'شروط الشركاء')}</a> {text('on behalf of this business.', 'نيابةً عن المطعم. الشروط مكتوبة بالإنجليزية.')}
              </span>
            </label>
            <button type="button" disabled={!termsTicked || accepting} onClick={() => void acceptTerms()}
              className="mt-3 rounded-xl bg-accent px-4 py-2 font-semibold text-white disabled:opacity-50">
              {accepting ? text('Saving…', 'جارٍ الحفظ…') : text('Accept', 'موافقة')}
            </button>
          </li>
        )}

        {checklist?.location_set === false && (
          <li className="rounded-xl border border-accent p-4 text-sm">
            <p className="font-bold">{text('Put your restaurant on the map', 'ضع مطعمك على الخريطة')}</p>
            <p className="mt-1 text-ink2">{text('Riders go to this pin. We need it before your restaurant can open.', 'يصل المندوب إلى هذا الدبوس، ونحتاجه قبل فتح مطعمك.')}</p>
            <div className="mt-3 flex flex-col gap-3">
              <LocationPicker value={pin} onChange={setPin} />
              <button type="button" disabled={!pin || savingPin} onClick={() => void savePin()}
                className="min-h-12 rounded-xl bg-accent px-4 py-3 font-semibold text-white disabled:opacity-50">
                {savingPin ? text('Saving…', 'جارٍ الحفظ…') : text('Save the location', 'حفظ الموقع')}
              </button>
            </div>
          </li>
        )}
        {checklist?.location_set === true && (
          <li className="rounded-xl border border-line p-4 text-sm">
            <span className="font-bold">{text('Location saved.', 'تم حفظ الموقع.')}</span>
          </li>
        )}

        {checklist?.payout_ready === false && (
          <li className="rounded-xl border border-accent p-4 text-sm">
            {companyPickup ? text('Sharm Eats must complete the company payout details for this branch.', 'على فريق شرم إيتس استكمال بيانات استلام مستحقات الشركة لهذا الفرع.')
              : isOwner ? <>
                <p className="font-bold">{text('Add your payout details', 'أضف بيانات استلام مستحقاتك')}</p>
                <p className="mt-1 text-ink2">{text('We need them before your restaurant can open.', 'نحتاجها قبل فتح مطعمك.')}</p>
                <div className="mt-3"><PayoutForm busy={savingPayout} onSubmit={sendPayout} /></div>
              </> : text('Only the owner can add these payout details. Ask the owner to sign in here.', 'المالك فقط يمكنه إضافة بيانات الاستلام. اطلب من المالك تسجيل الدخول هنا.')}
          </li>
        )}
        {checklist?.payout_ready === true && (
          <li className="rounded-xl border border-line p-4 text-sm">
            <span className="font-bold">{text('Payout details received.', 'تم استلام بيانات صرف المستحقات.')}</span>
          </li>
        )}

        {checklist?.service && paperTypes.length === 0 && !checklist.docs_decided && <li className="rounded-xl border border-line p-4 text-sm">
          {text('We will tell you here which papers your shop needs.', 'سنخبرك هنا بالمستندات المطلوبة لمتجرك.')}
        </li>}
        {checklist?.service && <li className="rounded-xl border border-line p-4 text-sm">
          {checklist.service === 'pharmacy'
            ? text('Personal care and hygiene only, no medicine.', 'منتجات العناية الشخصية والنظافة فقط، بدون أدوية.')
            : text('No medicine, alcohol, tobacco or vapes.', 'بدون أدوية أو كحول أو تبغ أو سجائر إلكترونية.')}{' '}
          {text('We review each product before it can go on sale, and again after a change. Choose Mark available now only for reviewed products in stock at this branch.', 'نراجع كل منتج قبل عرضه للبيع، ومرة أخرى بعد أي تعديل. اختر «إتاحة الصنف الآن» فقط للمنتجات التي تمت مراجعتها والمتوفرة في هذا الفرع.')}{' '}
          {text('If your shop was open before, your products and reviews are kept. Once we approve it again, choose Open for orders.', 'إذا كان متجرك مفتوحًا من قبل، فمنتجاتك ومراجعاتها محفوظة. بعد موافقتنا مرة أخرى اختر «افتح لاستقبال الطلبات».')}
        </li>}
        {paperTypes.length > 0 && <li className="rounded-xl border border-line p-4 text-sm">
          {!papersNeeded && <p className="font-bold">{text('Business papers can come later', 'مستندات المطعم يمكن إضافتها لاحقًا')}</p>}
          {papersNeeded && <p className="font-bold">
            {text(`Business documents (${approvedCount}/${paperTypes.length} approved)`, `مستندات المطعم (تمت الموافقة على ${approvedCount} من ${paperTypes.length.toLocaleString('ar-EG')})`)}
          </p>}
          <p className="mt-1 text-ink2">{papersNeeded
            ? text('A clear phone photo of each one is enough.', 'تكفي صورة واضحة بالهاتف لكل مستند.')
            : text('You can open without them. Add a clear phone photo of each one now or after you open.', 'يمكنك الفتح بدونها. أضف صورة واضحة بالهاتف لكل مستند الآن أو بعد الفتح.')}</p>
          {docs === null ? (
            <p className="mt-2 text-ink2">{text('Loading…', 'جارٍ التحميل…')}</p>
          ) : (
            <PaperRows types={paperTypes} docs={docs} uploading={uploading} onPick={(type, file) => void onPick(type, file)} />
          )}
        </li>}

        <li className="rounded-xl border border-line p-4 text-sm">
          {companyPickup ? <p className="font-bold">{text('Branch inventory', 'مخزون الفرع')}</p>
            : (checklist?.priced_items ?? 0) > 0 && toConfirm === 0
            ? <span className="font-bold">{text(`Menu ready: ${checklist?.priced_items} dishes with prices.`, `قائمة الطعام جاهزة: عدد الأصناف بالأسعار ${checklist?.priced_items}.`)}</span>
            : <>
              <p className="font-bold">{toConfirm > 0 ? text('Check your dishes', 'راجع أصنافك') : menuFiles > 0 ? text('We have your menu', 'وصلتنا قائمتك') : text('Menu still needed', 'قائمة الطعام مطلوبة')}</p>
              <p className="mt-1 text-ink2">{toConfirm > 0
                ? text('We read them from your menu. They count once you confirm the prices.', 'قرأناها من قائمتك. تُحتسب بعد أن تؤكد الأسعار.')
                : menuFiles > 0
                ? text('We make the dishes from it and check every price. You can still add files.', 'نضيف الأصناف منها ونراجع كل سعر. يمكنك إضافة ملفات أخرى.')
                : text('Send photos or a PDF and we make the dishes from it, or add them yourself with prices in EGP.', 'أرسل صورًا أو ملف PDF ونضيف الأصناف منه، أو أضفها بنفسك بالأسعار بالجنيه المصري.')}</p>
            </>}
          {checklist && !checklist.service && <div className="mt-3"><MenuReading restaurantId={staff.restaurant_id} visible={staff.restaurants.is_active === true} hasMenu={(checklist?.priced_items ?? 1) > 0} onToConfirm={setToConfirm} onConfirmed={() => void refresh()} /></div>}
          {!companyPickup && <div className="mt-3"><MenuFiles restaurantId={staff.restaurant_id} onWaiting={setMenuFiles} /></div>}
          <Link href={`/menu?brand=${encodeURIComponent(staff.restaurant_id)}`} className="mt-3 inline-block rounded-lg border border-line px-4 py-3 font-bold">
            {companyPickup ? text('Check branch stock', 'تحقق من مخزون الفرع')
              : (checklist?.priced_items ?? 0) > 0 ? text('Edit the menu', 'تعديل القائمة') : text('Add dishes yourself', 'أضف الأصناف بنفسك')}
          </Link>
        </li>

        <li className="rounded-xl border border-line p-4 text-sm">
          {text('Your restaurant first appears closed. Set your hours, then choose Open for orders when ready.', 'يظهر مطعمك مغلقًا في البداية. اضبط المواعيد ثم اختر «افتح لاستقبال الطلبات» عندما تكون جاهزًا.')}
        </li>
      </ol>

      {error && <p className="rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
    </MerchantApplication>
  );
}
