'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { ZONES } from '@/data/zones';
import { freshReceipt, mobileNumber, receiptFrom, validReceipt, type RiderLanguage } from '../drive/riderApplicationModel';
import SignUp from './SignUp';
import { choice, INQUIRY, INQUIRY_STORAGE, isInquiry, isSignup, LATER_KINDS, START_KINDS, inquiryStatus, kindFrom, papers, SIGNUP_KINDS, validInquiry, type Inquiry, type JoinKind } from './joinModel';
import '../drive/drive.css';
import './join.css';

const help = (lang: RiderLanguage) => 'https://wa.me/201116331112?text=' + encodeURIComponent(lang === 'ar'
  ? 'أهلاً شرم إيتس، عندي سؤال عن الانضمام ليكم.' : 'Hello Sharm Eats, I have a question about joining.');

export default function JoinPage() {
  const [lang, setLang] = useState<RiderLanguage>('en');
  const [ready, setReady] = useState(false);
  const [chosen, setKind] = useState<JoinKind | null>(null);
  // Someone who can't get the code leaves their number instead.
  const [noCode, setNoCode] = useState(false);
  const signing = isSignup(chosen) && !noCode ? chosen : null;
  const kind = isInquiry(chosen) && !signing ? chosen : null;
  const [receipt, setReceipt] = useState('');
  // A shared link shows its own form first; the full list is one press away.
  const [direct, setDirect] = useState(false);
  // What the server confirmed for this receipt. Never set from what was typed or chosen.
  const [saved, setSaved] = useState<Inquiry | null>(null);
  const [leftOut, setLeftOut] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', area: '', consent: false });
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<'invalid' | 'unavailable' | 'unknown' | 'lookup' | 'unsettled' | null>(null);
  const inFlight = useRef(false);
  const started = useRef(false);
  const card = useRef<HTMLElement>(null);
  const t = (en: string, ar: string) => lang === 'ar' ? ar : en;

  function remember(key: string) {
    setReceipt(key);
    try { window.localStorage.setItem(INQUIRY_STORAGE, key); } catch { /* storage is off; the private link is still shown */ }
  }
  function forget() {
    setReceipt(''); setSaved(null); setLeftOut(false); setCopied(false); setError(null);
    try { window.localStorage.removeItem(INQUIRY_STORAGE); } catch { /* optional */ }
  }

  async function check(key: string, fromLink: boolean): Promise<Inquiry | 'none' | 'failed'> {
    if (inFlight.current) return 'failed';
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const { data, error: failure } = await getSupabase().rpc('get_partner_inquiry_status', { p_receipt: key });
      if (failure) throw failure;
      if (validInquiry(data)) { remember(key); setSaved(data); return data; }
      if (data !== null) throw new Error('Unreadable inquiry');
      // A saved key the server never got belongs to an unfinished form: keep it for the retry.
      if (fromLink) setError('unknown');
      return 'none';
    } catch { setError('lookup'); return 'failed'; } finally { inFlight.current = false; setBusy(false); }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const url = new URL(window.location.href);
    setLang(url.searchParams.get('lang') === 'ar' ? 'ar' : 'en');
    const wanted = kindFrom(url.searchParams.get('for'));
    setKind(wanted);
    const shared = url.hash.includes('receipt=') ? receiptFrom(url.href) : null;
    setDirect(wanted !== null || shared !== null);
    let stored: string | null = null;
    try { stored = window.localStorage.getItem(INQUIRY_STORAGE); } catch { /* optional */ }
    // The private part never stays in the address bar.
    if (url.hash.includes('receipt=')) { url.hash = ''; window.history.replaceState(null, '', url); }
    setReady(true);
    const key = shared ?? (validReceipt(stored) ? stored : null);
    if (key) { setReceipt(key); void check(key, shared !== null); }
  // The effect only reads this browser's first address and storage.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A private link pasted into this open page changes only the hash, so nothing reloads by itself.
  useEffect(() => {
    const opened = () => { if (window.location.hash.includes('receipt=')) window.location.reload(); };
    window.addEventListener('hashchange', opened);
    return () => window.removeEventListener('hashchange', opened);
  }, []);

  function address(change: (url: URL) => void) {
    const url = new URL(window.location.href);
    change(url);
    window.history.replaceState(null, '', url);
  }
  const showCard = () => window.requestAnimationFrame(() => { card.current?.scrollIntoView({ block: 'start' }); card.current?.focus({ preventScroll: true }); });
  async function choose(next: JoinKind) {
    if (inFlight.current) return;
    setNoCode(false);
    if (isSignup(next)) {
      setKind(next); setError(null);
      address(url => url.searchParams.set('for', choice(next).link));
      showCard();
      return;
    }
    if (saved) setLeftOut(false);
    else if (validReceipt(receipt) && next !== kind) {
      // The last answer never came. Find out what happened to that request before another one starts.
      const found = await check(receipt, false);
      if (found === 'failed') { setError('unsettled'); showCard(); return; }
      if (found === 'none') forget(); else setLeftOut(found.kind !== next);
    }
    if (next !== kind) setForm(now => ({ ...now, consent: false }));
    setKind(next); setError(null);
    address(url => url.searchParams.set('for', INQUIRY[next].link));
    showCard();
  }
  /** Restaurants and drivers have an older way in. For the rest, a person calls. */
  function withoutCode() {
    if (chosen === 'restaurant') window.location.assign(`https://merchant.sharmeats.online/signup/?lang=${lang}`);
    else if (chosen === 'driver') window.location.assign(`/drive/?lang=${lang}&form=1`);
    else { setNoCode(true); showCard(); }
  }

  async function submit() {
    if (inFlight.current || !kind) return;
    const phone = mobileNumber(form.phone);
    const name = form.name.trim();
    if (!phone || name.length < 2 || !form.area || !form.consent) { setError('invalid'); return; }
    inFlight.current = true; setBusy(true); setError(null);
    const key = validReceipt(receipt) ? receipt : freshReceipt();
    let changed = false;
    try {
      remember(key); // before sending, so a lost reply can be retried without a second copy
      const { data, error: failure } = await getSupabase().rpc('submit_partner_inquiry', {
        p_receipt: key, p_kind: kind, p_name: name, p_phone: phone, p_area: form.area, p_consent: true,
      });
      changed = failure?.message === 'INQUIRY_MISMATCH';
      if (failure || !validInquiry(data) || data.kind !== kind) throw failure ?? new Error('Unconfirmed inquiry');
      setSaved(data); setLeftOut(false);
      setForm({ name: '', phone: '', area: '', consent: false });
    } catch { setError('unavailable'); } finally { inFlight.current = false; setBusy(false); }
    // The first try did arrive, and these details differ from it: show that one, and say so.
    if (changed) { setLeftOut(true); await check(key, false); }
  }

  const privateLink = ready && validReceipt(receipt) ? `${window.location.origin}/join/?lang=${lang}#receipt=${receipt}` : '';
  const home = lang === 'ar' ? '/ar/' : '/';
  const starting = (item: JoinKind | null) => START_KINDS.some(start => start === item);
  const option = (item: JoinKind) => <li key={item}><button type="button" data-join={choice(item).link} aria-pressed={chosen === item} disabled={!ready || busy} onClick={() => void choose(item)}>
    <strong>{choice(item).name[lang]}</strong><span>{choice(item).note[lang]}</span></button></li>;
  const field = (key: 'name' | 'phone', label: string, extra: React.InputHTMLAttributes<HTMLInputElement>) => <>
    <label htmlFor={`join-${key}`}>{label}</label>
    <input id={`join-${key}`} required value={form[key]} onChange={e => { const { value } = e.target; setForm(now => ({ ...now, [key]: value })); }} {...extra} />
  </>;

  return <main className="drive-page" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
    <header className="drive-header">
      <a href={home} aria-label="Sharm Eats">
        <Image src="/story-art/wordmark-green-cream.png" alt="Sharm Eats" width={180} height={41} priority unoptimized />
      </a>
      <nav aria-label={t('Language', 'اللغة')} className="drive-language">
        {(['ar', 'en'] as const).map(next => <button key={next} type="button" lang={next} aria-pressed={lang === next}
          onClick={() => { setLang(next); address(url => url.searchParams.set('lang', next)); }}>{next === 'ar' ? 'العربية' : 'English'}</button>)}
      </nav>
    </header>
    <div className="drive-body join-body">
      <div className="drive-intro">
        <span className="drive-tag">{t('SHARM EL SHEIKH', 'شرم الشيخ')}</span>
        <h1>{t('Join Sharm Eats.', 'انضم لشرم إيتس.')}</h1>
        {!direct && <p>{t('Choose what you do. It takes a minute.', 'اختار شغلك. مش هياخد منك دقيقة.')}</p>}
      </div>
      {!direct && <><section className="join-open" aria-labelledby="join-now">
        <h2 id="join-now">{t('Sign up now', 'سجّل دلوقتي')}</h2>
        <ul className="join-list">{SIGNUP_KINDS.map(option)}</ul>
      </section>
      <section aria-labelledby="join-later">
        <h2 id="join-later">{t('Not open yet', 'لسه مش متاح')}</h2>
        <p>{t('Leave your number and we will talk to you first.', 'سيب رقمك وهنكلمك الأول.')}</p>
        <ul className="join-list">{LATER_KINDS.filter(item => !isSignup(item)).map(option)}</ul>
      </section></>}
      {ready && signing && <section className="drive-card" ref={card} tabIndex={-1} aria-labelledby="join-card">
        <SignUp key={signing} kind={signing} lang={lang} onNoCode={withoutCode} />
      </section>}
      {ready && !signing && (kind || saved || error) && <section className="drive-card" ref={card} tabIndex={-1} aria-busy={busy} aria-labelledby="join-card">
        {saved ? <>
          <div role="status" aria-live="polite"><h2 id="join-card">{inquiryStatus[saved.status][lang][0]}</h2>
            <p className="join-kind">{INQUIRY[saved.kind].name[lang]}</p>
            <p className="drive-card-lead">{inquiryStatus[saved.status][lang][1]}</p>
            {starting(saved.kind) && saved.status !== 'closed' && <p className="join-papers">{papers[lang]}</p>}
            {(leftOut || (kind && kind !== saved.kind)) && <p className="join-left-out">{t('This is the request you sent first. What you changed or chose after it was not sent. Save the link below, then leave details again.', 'ده الطلب اللي بعته الأول. اللي غيّرته أو اخترته بعده ما اتبعتش. احفظ الرابط اللي تحت، وبعدين سيب بياناتك تاني.')}</p>}</div>
          <p className="drive-note">{t('Save this private link to check later, even on another phone.', 'احفظ الرابط الخاص ده عشان تتابع بعدين، حتى من موبايل تاني.')}</p>
          <label htmlFor="join-link">{t('Private link', 'الرابط الخاص')}</label>
          <input id="join-link" readOnly value={privateLink} dir="ltr" onFocus={e => e.target.select()} />
          <button className="drive-primary" type="button" onClick={async () => { try { await navigator.clipboard.writeText(privateLink); setCopied(true); } catch { document.getElementById('join-link')?.focus(); } }}>{copied ? t('Link copied', 'تم نسخ الرابط') : t('Copy private link', 'انسخ الرابط الخاص')}</button>
          <button className="drive-link" type="button" disabled={busy} onClick={() => void check(receipt, false)}>{busy ? t('Checking…', 'جارٍ التحقق…') : t('Check again', 'شوف الحالة تاني')}</button>
          <button className="drive-link" type="button" disabled={busy} onClick={() => { if (window.confirm(t('Have you saved the private link? This removes it from this browser.', 'حفظت الرابط الخاص؟ ده هيمسحه من المتصفح ده.'))) forget(); }}>{t('Leave details for something else', 'سيب بيانات لحاجة تانية')}</button>
        </> : kind ? <>
          <h2 id="join-card">{INQUIRY[kind].name[lang]}</h2>
          <p className="drive-card-lead">{starting(kind) ? papers[lang] : `${INQUIRY[kind].note[lang]} ${t('No documents or passwords here.', 'مش محتاجين مستندات أو كلمات مرور هنا.')}`}</p>
          <form noValidate onSubmit={e => { e.preventDefault(); void submit(); }}>
            {field('name', starting(kind) ? t('Your name', 'اسمك') : t('Your name or business name', 'اسمك أو اسم النشاط'), { autoComplete: 'name', maxLength: 80 })}
            {field('phone', t('Egyptian mobile / WhatsApp number', 'رقم الموبايل المصري / واتساب'), { type: 'tel', inputMode: 'tel', autoComplete: 'tel', maxLength: 40, placeholder: '01XXXXXXXXX', dir: 'ltr' })}
            <label htmlFor="join-area">{t('Area', 'المنطقة')}</label>
            <select id="join-area" required value={form.area} onChange={e => { const { value } = e.target; setForm(now => ({ ...now, area: value })); }}>
              <option value="">{t('Choose an area', 'اختار المنطقة')}</option>
              {ZONES.map(zone => <option key={zone.id} value={zone.id}>{zone[lang]}</option>)}
              <option value="other">{t('Other area', 'منطقة تانية')}</option>
            </select>
            <label className="drive-consent"><input type="checkbox" checked={form.consent} onChange={e => { const { checked } = e.target; setForm(now => ({ ...now, consent: checked })); }} />
              <span>{t('I agree that Sharm Eats can save my details and contact me about this. I have read the ', 'أوافق إن شرم إيتس تحفظ بياناتي وتتواصل معايا بخصوص ده. قرأت ')}<a href={starting(kind) ? `/privacy-cook/#${lang}` : '/privacy-restaurant/'} target="_blank" rel="noopener noreferrer">{t('partner privacy policy.', 'سياسة خصوصية الشركاء.')}</a>{!starting(kind) && t('', ' الصفحة مكتوبة بالإنجليزي.')}</span></label>
            <button className="drive-primary" type="submit" disabled={busy}>{busy ? t('Sending…', 'جارٍ الإرسال…') : t('Ask us to call me', 'خليهم يكلموني')}</button>
          </form>
          {starting(kind) && <p className="drive-note">{t('Already use the Sharm Eats app? ', 'بتستخدم تطبيق شرم إيتس؟ ')}<a href={`${home}cook/`}>{t('See how to apply there.', 'شوف إزاي تقدّم من هناك.')}</a></p>}
        </> : <h2 id="join-card">{t('Your request', 'طلبك')}</h2>}
        {error && <p role="alert" className="drive-error">{error === 'invalid' ? t('Check your name, Egyptian mobile number, area and consent.', 'راجع اسمك ورقم الموبايل المصري والمنطقة والموافقة.')
          : error === 'unavailable' ? t('We could not confirm that we got it. Try again here: it will not be saved twice. Or ask us on WhatsApp.', 'مقدرناش نتأكد إنه وصل. جرّب تاني من هنا، مش هيتسجّل مرتين. أو كلمنا على واتساب.')
          : error === 'unsettled' ? t('We can’t tell yet if your last request arrived, so nothing new was started. Choose again shortly.', 'لسه مش عارفين آخر طلب وصل ولا لأ، فما بدأناش طلب جديد. اختار تاني بعد شوية.')
          : error === 'lookup' ? t('We can’t show your request right now. Try again shortly.', 'مش قادرين نعرض طلبك دلوقتي. جرّب تاني بعد شوية.')
          : t('No request was found with that private link.', 'مفيش طلب بالرابط الخاص ده.')}</p>}
        {error === 'lookup' && !saved && <button className="drive-link" type="button" disabled={busy} onClick={() => void check(receipt, false)}>{t('Try again', 'جرّب تاني')}</button>}
      </section>}
      {direct && <p className="join-all"><button className="drive-link" type="button" data-join="all" onClick={() => setDirect(false)}>{t('See every way to join', 'شوف كل طرق الانضمام')}</button></p>}
      <aside className="drive-help"><h2>{t('Already started?', 'بدأت قبل كده؟')}</h2>
        <p>{t('Sign in to your dashboard or app with your login. Lost it before your first sign-in? Choose the same service and verify the same number again. If you only requested a call, open your saved link.', 'سجّل الدخول للوحة التحكم أو التطبيق ببيانات حسابك. ضاعت منك قبل أول دخول؟ اختار نفس الخدمة وأكّد نفس الرقم تاني. لو طلبت مكالمة بس، افتح الرابط اللي حفظته.')}</p>
        <a href={help(lang)} target="_blank" rel="noopener noreferrer">{t('Ask us on WhatsApp ↗', 'اسألنا على واتساب ↗')}</a>
        <p>{t('Never send passwords or identity documents by WhatsApp.', 'ما تبعتش كلمات مرور أو صور مستنداتك على واتساب.')}</p></aside>
    </div>
  </main>;
}
