'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { useDriverPapersLater } from '@/lib/partnerRules';
import type { DriverAndroidRelease } from '@/data/driverAndroidRelease';
import { ZONES } from '@/data/zones';
import { freshReceipt, mobileNumber, receiptFrom, RECEIPT_STORAGE, statusText, validReceipt, validStatus, type RiderLanguage, type RiderStatus } from './riderApplicationModel';
import './drive.css';

const VEHICLES = [
  ['motorbike', 'Motorbike', 'موتوسيكل'], ['scooter', 'Scooter', 'سكوتر'], ['car', 'Car', 'سيارة'],
] as const;

const DRIVER_APP_STORE = 'https://apps.apple.com/eg/app/sharm-eats-driver/id6777379638';
const androidHelp = (lang: RiderLanguage) => 'https://wa.me/201116331112?text=' + encodeURIComponent(lang === 'ar'
  ? 'أهلاً شرم إيتس، محتاج طريقة تثبيت تطبيق المندوب على أندرويد.' : 'Hello Sharm Eats, I need the approved Android Driver app installation instructions.');

const help = (lang: RiderLanguage) => 'https://wa.me/201116331112?text=' + encodeURIComponent(lang === 'ar'
  ? 'أهلاً شرم إيتس، محتاج مساعدة في التقديم كمندوب توصيل.' : 'Hello Sharm Eats, I need help with my rider application.');

const INSTALL_STEPS: Record<RiderLanguage, string[]> = {
  en: [
    'Tap the button on your Android phone, then open the downloaded file.',
    'If Android asks, allow installs from this browser, then tap Install. Keep Play Protect on.',
    'Turn that permission off again. Open Sharm Eats Driver and sign in with your login.',
  ],
  ar: [
    'اضغط على الزرار من موبايلك الأندرويد، وبعدين افتح الملف اللي نزل.',
    'لو أندرويد طلب إذن، اسمح بالتثبيت من المتصفح ده واضغط على «تثبيت». سيب Play Protect شغّال.',
    'بعد التثبيت، اقفل الإذن ده تاني. افتح Sharm Eats Driver وسجّل دخولك بحسابك.',
  ],
};

export default function RiderApplication({ android }: { android: DriverAndroidRelease }) {
  const [lang, setLang] = useState<RiderLanguage>('en');
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<'form' | 'lookup' | 'status'>('form');
  const [receipt, setReceipt] = useState('');
  const [lookup, setLookup] = useState('');
  const [status, setStatus] = useState<RiderStatus | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [area, setArea] = useState('');
  const [vehicle, setVehicle] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<'invalid' | 'unavailable' | 'unknown' | 'lookup' | null>(null);
  // The form for people who can't get a WhatsApp code. Our team calls them.
  const [byNumber, setByNumber] = useState(false);
  const papersLater = useDriverPapersLater();
  const inFlight = useRef(false);
  const autoStarted = useRef(false);
  const t = (en: string, ar: string) => lang === 'ar' ? ar : en;

  function remember(key: string) {
    setReceipt(key);
    try { window.localStorage.setItem(RECEIPT_STORAGE, key); } catch { /* browser storage disabled; the receipt link is still shown */ }
  }

  async function check(key: string, initial = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null);
    try {
      const { data, error: failure } = await getSupabase().rpc('get_rider_application_status', { p_receipt: key });
      if (failure) throw failure;
      if (!validStatus(data)) {
        // An unknown second receipt must not discard an already confirmed
        // application or allow the old receipt to be reused for a new form.
        if (initial || key === receipt) setStatus(null);
        if (status && key === receipt) {
          setReceipt('');
          try { window.localStorage.removeItem(RECEIPT_STORAGE); } catch { /* optional */ }
        }
        setView(initial ? 'form' : 'lookup');
        if (initial) setByNumber(true); // they were filling it in
        setError('unknown');
        return;
      }
      remember(key); setStatus(data); setView('status');
    } catch {
      // Never convert a service failure to a not-found application.
      setView(previous => previous === 'status' ? 'status' : 'lookup');
      setLookup(key); setError('lookup');
    } finally { inFlight.current = false; setBusy(false); }
  }

  useEffect(() => {
    if (autoStarted.current) return;
    autoStarted.current = true;
    const url = new URL(window.location.href);
    setLang(url.searchParams.get('lang') === 'ar' ? 'ar' : 'en');
    setByNumber(url.searchParams.get('form') === '1');
    const sharedKey = new URLSearchParams(url.hash.slice(1)).get('receipt');
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(RECEIPT_STORAGE); } catch { /* optional */ }
    const fromLink = validReceipt(sharedKey);
    const key = fromLink ? sharedKey : validReceipt(stored) ? stored : null;
    // Fragments never leave the browser, and remove the receipt from history's
    // current URL after opening it. No analytics or third-party scripts here.
    if (sharedKey !== null) { url.hash = ''; window.history.replaceState(null, '', url); }
    setReady(true);
    // An invalid shared link must not overwrite a different saved receipt.
    // Stored keys may represent an unconfirmed submission; preserve those for retry.
    if (key) { if (!fromLink) setReceipt(key); setLookup(key); void check(key, !fromLink); }
  // The effect only reads this browser's initial URL/storage.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function language(next: RiderLanguage) {
    setLang(next);
    const url = new URL(window.location.href);
    url.searchParams.set('lang', next);
    window.history.replaceState(null, '', url);
  }

  async function submit() {
    if (inFlight.current) return;
    // Only an unresolved receipt can be used for a form retry. A confirmed
    // application must first go through the explicit Start a different application action.
    if (status) { setView('status'); return; }
    const mobile = mobileNumber(phone);
    if (!mobile || name.trim().length < 2 || name.trim().length > 80 || !area || !vehicle || !consent) {
      setError('invalid'); return;
    }
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const key = validReceipt(receipt) ? receipt : freshReceipt();
      remember(key); // save BEFORE sending, so a lost response is recoverable
      const { data, error: failure } = await getSupabase().rpc('submit_rider_application', {
        p_receipt: key, p_name: name.trim(), p_phone: mobile, p_area: area, p_vehicle: vehicle, p_consent: true,
      });
      if (failure || !validStatus(data)) throw failure ?? new Error('Unconfirmed application');
      setStatus(data); setView('status');
      // No PII remains in component state after a confirmed submission.
      setName(''); setPhone(''); setConsent(false);
    } catch {
      setError('unavailable');
    } finally { inFlight.current = false; setBusy(false); }
  }

  function startFresh() {
    setError(null); setStatus(null); setReceipt(''); setLookup(''); setCopied(false); setName(''); setPhone(''); setArea(''); setVehicle(''); setConsent(false);
    try { window.localStorage.removeItem(RECEIPT_STORAGE); } catch { /* optional */ }
    setView('form');
  }
  const privateLink = ready && validReceipt(receipt) ? `${window.location.origin}/drive/?lang=${lang}#receipt=${receipt}` : '';
  const displayedStatus = status ? statusText[status][lang] : null;

  return <main className="drive-page" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
    <header className="drive-header">
      <a href={lang === 'ar' ? '/ar/' : '/'} aria-label="Sharm Eats">
        <Image src="/story-art/wordmark-green-cream.png" alt="Sharm Eats" width={180} height={41} priority unoptimized />
      </a>
      <nav aria-label={t('Language', 'اللغة')} className="drive-language">
        <button type="button" lang="ar" onClick={() => language('ar')} aria-pressed={lang === 'ar'}>العربية</button>
        <button type="button" lang="en" onClick={() => language('en')} aria-pressed={lang === 'en'}>English</button>
      </nav>
    </header>
    <div className="drive-body">
      <div className="drive-intro">
        <span className="drive-tag">{t('SHARM EL SHEIKH · RIDERS', 'شرم الشيخ · مناديب التوصيل')}</span>
        <h1>{t('Drive with Sharm Eats.', 'انضم لمناديب شرم إيتس.')}</h1>
        <p>{papersLater ? t('Sign up in a minute, with no papers. You can add your ID, driving licence and vehicle registration in the Driver app later.', 'سجّل في دقيقة ومن غير أوراق. تقدر تضيف البطاقة ورخصة القيادة ورخصة المركبة من تطبيق المندوب بعدين.')
          : t('Sign up in a minute, with no papers. You upload your ID, driving licence and vehicle registration in the Driver app before your first delivery.', 'سجّل في دقيقة ومن غير أوراق. ترفع البطاقة ورخصة القيادة ورخصة المركبة من تطبيق المندوب قبل أول توصيلة.')}</p>
        <a className="drive-download-jump" href="#driver-downloads">{t('Already have a login? Get the Driver app ↓', 'عندك حساب؟ نزّل تطبيق المندوب ↓')}</a>
      </div>
      <ol className="drive-steps" aria-label={t('Onboarding process', 'خطوات التسجيل')}>
        <li><b>1</b>{t('Confirm your number', 'أكّد رقمك')}</li><li><b>2</b>{t('Get your login', 'استلم حسابك')}</li><li><b>3</b>{t('Open the app', 'افتح التطبيق')}</li>
      </ol>
      <section className="drive-card" aria-busy={!ready || busy}>
        {!ready || (busy && !status && view === 'form' && !name) ? <p role="status">{t('Loading…', 'جارٍ التحميل…')}</p> : <>
          {view === 'form' && !byNumber && <>
            <h2>{t('Get your login now', 'استلم حسابك دلوقتي')}</h2>
            <p className="drive-card-lead">{t('We send a code to your WhatsApp, then you get your Driver app login.', 'هنبعتلك كود على واتساب، وبعدها تستلم حساب تطبيق المندوب.')}</p>
            <a className="drive-primary drive-signup" data-drive="join" href={`/join/?lang=${lang}&for=driver`}>{t('Sign up as a driver', 'سجّل كمندوب')}</a>
            <button className="drive-link" type="button" data-drive="number" onClick={() => setByNumber(true)}>{t('No WhatsApp code? Leave your number', 'مفيش كود واتساب؟ سيب رقمك')}</button>
            <button className="drive-link" type="button" disabled={busy} onClick={() => { setError(null); setView('lookup'); }}>{t('Already applied? Check your application', 'قدّمت قبل كده؟ تابع طلبك')}</button>
          </>}
          {view === 'form' && byNumber && <>
            <h2>{t('Rider application', 'طلب الانضمام')}</h2>
            <p className="drive-card-lead">{t('No documents or passwords are needed here. You must have a suitable vehicle, a valid licence and its registration.', 'مش مطلوب مستندات أو كلمات مرور هنا. لازم تكون عندك مركبة مناسبة ورخصة قيادة ورخصة للمركبة.')}</p>
            <form onSubmit={e => { e.preventDefault(); void submit(); }}>
              <label htmlFor="rider-name">{t('Full name', 'الاسم بالكامل')}</label>
              <input id="rider-name" autoComplete="name" required minLength={2} maxLength={80} value={name} onChange={e => setName(e.target.value)} placeholder={t('Your full name', 'اسمك بالكامل')} />
              <label htmlFor="rider-phone">{t('Egyptian mobile / WhatsApp number', 'رقم الموبايل المصري / واتساب')}</label>
              <input id="rider-phone" type="tel" inputMode="tel" autoComplete="tel" required maxLength={40} value={phone} onChange={e => setPhone(e.target.value)} placeholder="01XXXXXXXXX" dir="ltr" />
              <label htmlFor="rider-area">{t('Your usual area', 'المنطقة اللي بتشتغل فيها')}</label>
              <select id="rider-area" value={area} onChange={e => setArea(e.target.value)} required>
                <option value="">{t('Choose an area', 'اختار المنطقة')}</option>
                {ZONES.map(zone => <option key={zone.id} value={zone.id}>{zone[lang]}</option>)}
                <option value="other">{t('Other area', 'منطقة تانية')}</option>
              </select>
              <label htmlFor="rider-vehicle">{t('Vehicle', 'نوع المركبة')}</label>
              <select id="rider-vehicle" value={vehicle} onChange={e => setVehicle(e.target.value)} required>
                <option value="">{t('Choose your vehicle', 'اختار نوع المركبة')}</option>
                {VEHICLES.map(([id, en, ar]) => <option key={id} value={id}>{t(en, ar)}</option>)}
              </select>
              <label className="drive-consent"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} required />
                <span>{t('I agree that Sharm Eats can save my details and contact me about this application. I have read the ', 'أوافق إن شرم إيتس تحفظ بياناتي وتتواصل معايا بخصوص الطلب ده. قرأت ')}<a href="/privacy-driver/" target="_blank" rel="noopener noreferrer">{t('driver privacy policy.', 'سياسة خصوصية المناديب.')}</a></span>
              </label>
              <button className="drive-primary" disabled={busy} type="submit">{busy ? t('Sending…', 'جارٍ إرسال الطلب…') : t('Send my application', 'ابعت طلب الانضمام')}</button>
            </form>
            <button className="drive-link" type="button" disabled={busy} onClick={() => { setError(null); setView('lookup'); }}>{t('Already applied? Check your application', 'قدّمت قبل كده؟ تابع طلبك')}</button>
          </>}
          {view === 'lookup' && <>
            <h2>{t('Check your application', 'تابع طلبك')}</h2>
            <p className="drive-card-lead">{t('Paste the private status link or receipt code you saved after applying.', 'الصق رابط المتابعة الخاص بيك أو كود الطلب اللي حفظته بعد التقديم.')}</p>
            <form onSubmit={e => { e.preventDefault(); const key = receiptFrom(lookup); if (key) void check(key); else setError('unknown'); }}>
              <label htmlFor="rider-receipt">{t('Private link or code', 'الرابط الخاص أو الكود')}</label>
              <input id="rider-receipt" value={lookup} onChange={e => setLookup(e.target.value)} autoComplete="off" maxLength={400} dir="ltr" required />
              <button type="submit" className="drive-primary" disabled={busy}>{busy ? t('Checking…', 'جارٍ التحقق…') : t('Check status', 'شوف حالة الطلب')}</button>
            </form>
            <button type="button" className="drive-link" disabled={busy} onClick={() => { setView(status ? 'status' : 'form'); setError(null); }}>{status ? t('Back to my saved status', 'الرجوع لحالة طلبي') : t('Back to application', 'الرجوع للتقديم')}</button>
          </>}
          {view === 'status' && displayedStatus && <>
            <div className="drive-receipt-badge" aria-hidden="true">{status === 'rejected' ? '!' : '✓'}</div>
            <div role="status" aria-live="polite"><h2>{displayedStatus[0]}</h2><p className="drive-card-lead">{displayedStatus[1]}</p></div>
            <p className="drive-note">{t('Save this private link to check your status later, even on another phone. Keep it private. It is not your Driver app login.', 'احفظ رابط المتابعة الخاص بيك عشان تعرف حالة طلبك بعدين حتى من موبايل تاني. خليه معاك وما تبعتوش لحد. ده مش حساب دخول تطبيق المندوب.')}</p>
            <label htmlFor="private-link">{t('Private application link', 'رابط متابعة الطلب الخاص')}</label>
            <input id="private-link" readOnly value={privateLink} dir="ltr" onFocus={e => e.target.select()} />
            <button className="drive-primary" type="button" onClick={async () => { try { await navigator.clipboard.writeText(privateLink); setCopied(true); } catch { const field = document.getElementById('private-link') as HTMLInputElement | null; field?.focus(); field?.select(); } }}>{copied ? t('Link copied', 'تم نسخ الرابط') : t('Copy private link', 'انسخ رابط المتابعة')}</button>
            <button className="drive-link" type="button" disabled={busy} onClick={() => void check(receipt)}>{busy ? t('Checking…', 'جارٍ التحقق…') : t('Refresh status', 'حدّث حالة الطلب')}</button>
            <button className="drive-link" type="button" disabled={busy} onClick={() => { setLookup(''); setView('lookup'); setError(null); }}>{t('Check another application', 'تابع طلب تاني')}</button>
            <button className="drive-link" type="button" disabled={busy} onClick={() => { if (window.confirm(t('Have you saved this private link? Starting another application removes it from this browser.', 'حفظت رابط المتابعة الخاص بيك؟ تقديم طلب تاني هيمسح الرابط من المتصفح ده.'))) startFresh(); }}>{t('Start a different application', 'قدّم طلب جديد')}</button>
          </>}
          {error && <p role="alert" className="drive-error">{error === 'invalid' ? t('Check your name, Egyptian mobile number, area, vehicle and consent.', 'راجع الاسم ورقم الموبايل المصري والمنطقة والمركبة والموافقة.') : error === 'unavailable' ? t('We could not confirm your application. Try again here; if it was received, retrying will not create another. Or ask us for help on WhatsApp.', 'مقدرناش نأكد استلام طلبك. جرّب تاني من نفس الصفحة. لو الطلب اتسجّل مش هيتكرر. أو تواصل معانا على واتساب.') : error === 'lookup' ? t('Status is unavailable right now. Try again shortly.', 'حالة الطلب مش متاحة دلوقتي. جرّب تاني بعد شوية.') : t('No application was found with that private link. Check the link or continue the application form.', 'مفيش طلب بالرابط الخاص ده. راجع الرابط أو كمّل استمارة التقديم.')}</p>}
        </>}
      </section>
      <section id="driver-downloads" className="drive-card drive-downloads" aria-labelledby="driver-downloads-title">
        <h2 id="driver-downloads-title">{t('Download Sharm Eats Driver', 'نزّل تطبيق مناديب شرم إيتس')}</h2>
        <p className="drive-card-lead">{papersLater ? t('Installing the Driver app does not give you delivery access. Sign up above to get your login.', 'تثبيت التطبيق لوحده مش معناه إنك تقدر توصل طلبات. سجّل من فوق عشان تستلم حسابك.')
          : t('Installing the Driver app does not give you delivery access. Sign up above to get your login. We check your documents before you take orders.', 'تثبيت التطبيق لوحده مش معناه إنك تقدر توصل طلبات. سجّل من فوق عشان تستلم حسابك. بنراجع مستنداتك قبل ما تستقبل طلبات.')}</p>
        <div className="drive-download-options">
          <article className="drive-download-option">
            <h3>{t('iPhone', 'آيفون')}</h3>
            <p>{t('Available on the Egyptian App Store.', 'متاح على متجر آب ستور المصري.')}</p>
            <a className="drive-download-action" href={DRIVER_APP_STORE} target="_blank" rel="noopener noreferrer" data-driver-download="ios">{t('Download on the App Store ↗', 'نزّل من آب ستور ↗')}</a>
          </article>
          <article className="drive-download-option">
            <h3>{t('Android', 'أندرويد')}</h3>
            {android ? <>
              <p>{t('Download the official driver app directly from Sharm Eats.', 'نزّل تطبيق المندوب الرسمي مباشرة من شرم إيتس.')}</p>
              <a className="drive-download-action" href={android.path} download data-driver-download="android">
                <span>{t('Download for Android', 'نزّل للأندرويد')} · <bdi>{new Intl.NumberFormat(lang, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 }).format(android.bytes / 1_000_000)}</bdi></span>
              </a>
              <p className="drive-download-version" dir="ltr">{android.version} ({android.build}) · Android {android.minAndroid}+</p>
              <ol className="drive-install">{INSTALL_STEPS[lang].map(step => <li key={step}>{step}</li>)}</ol>
              <p>{t('For now, updates to this version come from this page, not from Google Play. Install each new version over the old one.', 'تحديثات النسخة دي دلوقتي بتنزل من الصفحة دي، مش من Google Play. ثبّت كل إصدار جديد فوق القديم.')}</p>
              <details className="drive-integrity">
                <summary>{t('Check the file', 'مراجعة الملف')}</summary>
                <dl>
                  <dt>{t('Package name', 'اسم الحزمة')}</dt><dd dir="ltr">{android.packageId}</dd>
                  <dt>{t('File', 'الملف')} · SHA-256</dt><dd dir="ltr">{android.sha256}</dd>
                  <dt>{t('Signing certificate', 'شهادة التوقيع')} · SHA-256</dt><dd dir="ltr">{android.signerSha256}</dd>
                </dl>
              </details>
            </> : <>
              <p>{t('A public Android driver download is not available here yet. Ask the team for the approved installation instructions.', 'رابط تحميل عام لتطبيق المندوب على أندرويد مش متاح هنا دلوقتي. تواصل مع الفريق عشان تعرف طريقة التثبيت المعتمدة.')}</p>
              <a className="drive-download-action drive-download-secondary" href={androidHelp(lang)} target="_blank" rel="noopener noreferrer" data-driver-download="android-help">{t('Android installation help ↗', 'مساعدة في تثبيت تطبيق أندرويد ↗')}</a>
            </>}
          </article>
        </div>
      </section>
      <aside className="drive-help"><h2>{t('Need help applying?', 'محتاج مساعدة في التقديم؟')}</h2><p>{t('Chat with Sharm Eats. Never send passwords or identity documents by WhatsApp.', 'تواصل مع شرم إيتس. ما تبعتش كلمات مرور أو صور مستنداتك على واتساب.')}</p><a href={help(lang)} target="_blank" rel="noopener noreferrer">{t('WhatsApp support ↗', 'مساعدة واتساب ↗')}</a></aside>
    </div>
  </main>;
}
