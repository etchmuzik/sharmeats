'use client';

import Image from 'next/image';
import { useEffect, useRef, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { useDriverPapersLater } from '@/lib/partnerRules';
import type { DriverAndroidRelease } from '@/data/driverAndroidRelease';
import { linkFrom, loginFrom, phoneOf, START_STORAGE, type StartLanguage, type StartLink, type StartLogin } from './startModel';
import '../drive/drive.css';
import './start.css';

const APP_STORE = 'https://apps.apple.com/eg/app/sharm-eats-driver/id6777379638';
const DASHBOARD = 'https://merchant.sharmeats.online/login/';

/**
 * Where the private link from an admin lands. Opening the page asks nothing and
 * uses nothing up. "Show my login" asks for it, and gives the same answer until they sign in.
 */
export default function StartPage({ android }: { android: DriverAndroidRelease }) {
  const [lang, setLang] = useState<StartLanguage>('en');
  const [phone, setPhone] = useState<'ios' | 'android'>('android');
  const [link, setLink] = useState<StartLink | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'ended' | 'missing'>('loading');
  const [login, setLogin] = useState<StartLogin | null>(null);
  const [busy, setBusy] = useState(false);
  const [offline, setOffline] = useState(false);
  const [copied, setCopied] = useState<'login' | 'password' | null>(null);
  const papersLater = useDriverPapersLater();
  const started = useRef(false);
  const inFlight = useRef(false);
  const t = (en: string, ar: string) => lang === 'ar' ? ar : en;

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const url = new URL(window.location.href);
    const asked = url.searchParams.get('lang');
    setLang(asked === 'ar' || asked === 'en' ? asked : navigator.language.startsWith('ar') ? 'ar' : 'en');
    setPhone(phoneOf(navigator.userAgent));
    let found = linkFrom(url.hash);
    try {
      if (found) window.sessionStorage.setItem(START_STORAGE, url.hash);
      else found = linkFrom(window.sessionStorage.getItem(START_STORAGE) ?? '');
    } catch { /* The link in the message still works. */ }
    // Out of the address bar, so it isn't shared by accident.
    if (url.hash) { url.hash = ''; window.history.replaceState(null, '', url); }
    setLink(found);
    setState(found ? 'ready' : 'missing');
  }, []);

  async function show() {
    if (inFlight.current || !link) return;
    inFlight.current = true; setBusy(true); setOffline(false); setCopied(null);
    try {
      const { data, error } = await getSupabase().functions.invoke('partner-start', { body: { token: link.token } });
      const made = error ? null : loginFrom(data);
      if (made) { setLogin(made); return; }
      if ((error as { context?: Response } | null)?.context?.status === 410) {
        try { window.sessionStorage.removeItem(START_STORAGE); } catch { /* optional */ }
        setLogin(null); setState('ended');
        return;
      }
      setOffline(true);
    } catch { setOffline(true); } finally { inFlight.current = false; setBusy(false); }
  }

  async function copy(field: 'login' | 'password') {
    if (!login) return;
    try { await navigator.clipboard.writeText(login[field]); setCopied(field); }
    catch {
      const input = document.getElementById(`start-${field}`) as HTMLTextAreaElement | null;
      input?.focus(); input?.select();
    }
  }

  const driver = link?.kind !== 'restaurant';
  const help = 'https://wa.me/201116331112?text=' + encodeURIComponent(state === 'ended'
    ? t('Hello Sharm Eats, my login link has ended. Please send me a new one.', 'أهلاً شرم إيتس، رابط الدخول بتاعي انتهى. ابعتولي رابط جديد من فضلكم.')
    : t('Hello Sharm Eats, I need help signing in.', 'أهلاً شرم إيتس، محتاج مساعدة في تسجيل الدخول.'));

  const field = (id: 'login' | 'password', label: string) => <div className="start-field">
    <label htmlFor={`start-${id}`}>{label}</label>
    <div>
      {/* A text area shows the whole email on a small phone, also in a screenshot. */}
      <textarea id={`start-${id}`} readOnly dir="ltr" rows={Math.ceil(login![id].length / 18)} value={login![id]} onFocus={e => e.target.select()} />
      <button type="button" onClick={() => void copy(id)}>{copied === id ? t('Copied', 'اتنسخ') : t('Copy', 'انسخ')}</button>
    </div>
  </div>;

  const showLogin = <>
    {!login ? <>
      <p>{t('Nobody else sees it. Press when you are ready to sign in.', 'محدش غيرك هيشوفها. اضغط لما تكون جاهز تسجّل الدخول.')}</p>
      <button type="button" className="drive-primary" disabled={busy} onClick={() => void show()}>{busy ? t('One moment…', 'لحظة واحدة…') : t('Show my login', 'اعرض بيانات الدخول')}</button>
    </> : <div role="status">
      {field('login', t('Email address', 'البريد الإلكتروني'))}
      {field('password', t('Password', 'كلمة المرور'))}
      <p className="start-small">{t('Take a screenshot to keep it. If this page closes before you sign in, open the link in our message again.', 'خد لقطة شاشة عشان تحتفظ بيها. لو الصفحة اتقفلت قبل ما تسجّل الدخول، افتح الرابط من رسالتنا تاني.')}</p>
    </div>}
    {offline && <p role="alert" className="drive-error">{t('No connection to us right now. Check your internet, then press again. Your link still works.', 'مفيش اتصال دلوقتي. راجع الإنترنت واضغط تاني. الرابط بتاعك لسه شغّال.')}
      {login && <> <button type="button" className="start-again" onClick={() => void show()}>{t('Try again', 'حاول تاني')}</button></>}</p>}
  </>;

  const iphone = <a className="drive-download-action" href={APP_STORE} target="_blank" rel="noopener noreferrer">{t('Get it on the App Store', 'نزّله من آب ستور')}</a>;
  const droid = android && <a className="drive-download-action" href={android.path} download>{t('Download for Android', 'نزّل للأندرويد')}</a>;
  const other = phone === 'ios' ? (android ? t('I have an Android phone', 'موبايلي أندرويد') : null) : t('I have an iPhone', 'موبايلي آيفون');

  return <main className="drive-page start-page" lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
    <header className="drive-header">
      <a href={lang === 'ar' ? '/ar/' : '/'} aria-label="Sharm Eats">
        <Image src="/story-art/wordmark-green-cream.png" alt="Sharm Eats" width={180} height={41} priority unoptimized />
      </a>
      <nav aria-label={t('Language', 'اللغة')} className="drive-language">
        <button type="button" lang="ar" onClick={() => setLang('ar')} aria-pressed={lang === 'ar'}>العربية</button>
        <button type="button" lang="en" onClick={() => setLang('en')} aria-pressed={lang === 'en'}>English</button>
      </nav>
    </header>
    <div className="drive-body">
      {state === 'loading' ? <p role="status">{t('Loading…', 'جارٍ التحميل…')}</p>
        : state !== 'ready' ? <section className="drive-card">
          <h1>{state === 'ended' ? t('This link has ended', 'الرابط ده انتهى') : t('Open the link in our message', 'افتح الرابط من رسالتنا')}</h1>
          <p className="drive-card-lead">{state === 'ended'
            ? t('It stops after you sign in, after 3 days, or when we send you a new one. Already signed in? Just open the app or the dashboard.', 'الرابط بيقف بعد ما تسجّل الدخول، أو بعد ٣ أيام، أو لما نبعتلك رابط جديد. لو سجّلت الدخول قبل كده، افتح التطبيق أو لوحة المطعم على طول.')
            : t('This page needs the private link we sent you on WhatsApp. Open it from there again.', 'الصفحة دي محتاجة الرابط الخاص اللي بعتناهولك على واتساب. افتحه من هناك تاني.')}</p>
          <a className="drive-primary start-link" href={help} target="_blank" rel="noopener noreferrer">{t('Ask us for a new link', 'اطلب رابط جديد')}</a>
        </section>
        : <>
          <div className="drive-intro">
            <h1>{login?.name ? t(`Welcome, ${login.name}`, `أهلاً ${login.name}`) : t('Welcome to Sharm Eats', 'أهلاً بيك في شرم إيتس')}</h1>
            <p>{t('Three steps to get started.', 'تلات خطوات عشان تبدأ.')}</p>
          </div>
          <ol className="start-steps">
            {driver ? <>
              <li className="drive-card"><h2>{t('Get the driver app', 'نزّل تطبيق المندوب')}</h2>
                {phone === 'ios' ? iphone : droid ?? iphone}
                {phone === 'android' && android && <p className="start-small">{t('Open the file after it downloads. If your phone asks, allow the install and press Install.', 'افتح الملف بعد ما ينزل. لو الموبايل طلب إذن، اسمح بالتثبيت واضغط «تثبيت».')}</p>}
                {other && <details className="start-other"><summary>{other}</summary>{phone === 'ios' ? droid : iphone}</details>}
              </li>
              <li className="drive-card"><h2>{t('Sign in', 'سجّل الدخول')}</h2>
                {showLogin}
                {login && <>
                  <p>{t('Copy the email and paste it in the app. Come back, copy the password and paste it too. Then press Sign in.', 'انسخ البريد والصقه في التطبيق. ارجع هنا، انسخ كلمة المرور والصقها. بعدها اضغط «تسجيل الدخول».')}</p>
                  <a className="drive-primary start-link" href="sharmeatsdriver://signin">{t('Open the driver app', 'افتح تطبيق المندوب')}</a>
                </>}
              </li>
              <li className="drive-card"><h2>{papersLater ? t('Add your papers when you can', 'ضيف أوراقك لما تقدر') : t('Add your papers before your first delivery', 'ضيف أوراقك قبل أول توصيلة')}</h2>
                <ul><li>{t('National ID', 'بطاقة الرقم القومي')}</li><li>{t('Driving licence', 'رخصة القيادة')}</li><li>{t('Vehicle registration', 'رخصة المركبة')}</li></ul>
                <p>{papersLater
                  ? t('You can start without them. When you have them, press Verification documents in the app and send a photo of each.', 'تقدر تبدأ من غيرها. لما تبقى معاك، اضغط «مستندات التحقق» في التطبيق وابعت صورة لكل واحدة.')
                  : t('In the app, press Verification documents and send a photo of each. You can sign in now and add them later, but we need them before you can deliver.', 'من التطبيق اضغط «مستندات التحقق» وابعت صورة لكل واحدة. تقدر تسجّل الدخول دلوقتي وتضيفها بعدين، بس لازم تكون عندنا قبل ما تبدأ توصيل.')}</p>
              </li>
            </> : <>
              <li className="drive-card"><h2>{t('Get your login', 'استلم بيانات الدخول')}</h2>{showLogin}</li>
              <li className="drive-card"><h2>{t('Open your dashboard', 'افتح لوحة التحكم')}</h2>
                <p>{t('Save your login first. This button then signs you in by itself.', 'احفظ بيانات الدخول الأول. الزرار ده هيسجّل دخولك لوحده.')}</p>
                {/* The secret goes after the #, which no server sees. */}
                {login ? <a className="drive-primary start-link" href={`${DASHBOARD}?lang=${lang}#start=${link!.token}`}>{t('Open the dashboard', 'افتح لوحة التحكم')}</a>
                  : <button type="button" className="drive-primary" disabled>{t('Open the dashboard', 'افتح لوحة التحكم')}</button>}
              </li>
              <li className="drive-card"><h2>{t('Finish your details', 'كمّل بياناتك')}</h2>
                <ul>
                  <li>{t('Accept the partner terms', 'وافق على شروط الشركاء')}</li>
                  <li>{t('Add your menu', 'أضف المنيو')}</li>
                  <li>{t('Tell us where to pay you', 'اكتب بيانات استلام الفلوس')}</li>
                  <li>{t('Put the pin on the map', 'حط الدبوس على الخريطة')}</li>
                </ul>
                <p>{t('The dashboard shows what is left, and when customers can see you.', 'لوحة التحكم هتوريك إيه اللي ناقص، وإمتى العملا يقدروا يشوفوك.')}</p>
              </li>
            </>}
          </ol>
          <aside className="drive-help"><h2>{t('Stuck?', 'واقف في حاجة؟')}</h2>
            <a href={help} target="_blank" rel="noopener noreferrer">{t('Message us on WhatsApp', 'كلّمنا على واتساب')}</a></aside>
        </>}
    </div>
  </main>;
}
