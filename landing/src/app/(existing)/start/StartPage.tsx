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
 * Opens a private link from Join or an admin. Opening the page asks nothing and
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
      else if (url.hash) window.sessionStorage.removeItem(START_STORAGE);
      else found = linkFrom(window.sessionStorage.getItem(START_STORAGE) ?? '');
    } catch { /* Without tab storage the link still works on the first visit. */ }
    // Out of the address bar, so it isn't shared by accident.
    if (url.hash) { url.hash = ''; window.history.replaceState(null, '', url); }
    setLink(found);
    setState(found ? 'ready' : 'missing');
  }, []);

  // A second link can change only the fragment in this tab. Drop the previous
  // login, in-flight request and review status before reading the new link.
  useEffect(() => {
    const opened = () => { if (window.location.hash) window.location.reload(); };
    window.addEventListener('hashchange', opened);
    return () => window.removeEventListener('hashchange', opened);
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
  const waiting = link?.waits === true;
  const retry = `/join/?lang=${lang}${link?.join ? `&for=${link.join}` : ''}`;
  const recover = <p className="start-small">
    {t('Signed up here but haven’t signed in yet? Choose the same service and verify the same number to get a new login link.', 'سجّلت هنا ولسه ما دخلتش حسابك؟ اختار نفس الخدمة وأكّد نفس الرقم عشان تستلم رابط دخول جديد.')}
    <br /><a className="start-again" href={retry}>{t('Return to Join', 'ارجع لصفحة التسجيل')}</a>
  </p>;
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
      <p className="start-small">{link?.join
        ? t('Save your login privately. If this page closes before your first sign-in, go back to Join and verify the same number for the same service.', 'احفظ بيانات الدخول لنفسك. لو الصفحة اتقفلت قبل أول دخول، ارجع لصفحة التسجيل واختار نفس الخدمة وأكّد نفس الرقم.')
        : t('Save your login privately. If this page closes before you sign in, open the link in our message again.', 'احفظ بيانات الدخول لنفسك. لو الصفحة اتقفلت قبل ما تسجّل الدخول، افتح الرابط من رسالتنا تاني.')}</p>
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
          <h1>{state === 'ended' ? t('This link has ended', 'الرابط ده انتهى') : t('Find your login', 'استرجع بيانات الدخول')}</h1>
          <p className="drive-card-lead">{state === 'ended'
            ? t('It stops after you sign in, after 3 days, or when we send you a new one. Already signed in? Just open the app or the dashboard.', 'الرابط بيقف بعد ما تسجّل الدخول، أو بعد ٣ أيام، أو لما نبعتلك رابط جديد. لو سجّلت الدخول قبل كده، افتح التطبيق أو لوحة المطعم على طول.')
            : t('If our team sent you a private link on WhatsApp, open it from that message.', 'لو فريقنا بعتلك رابط خاص على واتساب، افتحه من الرسالة.')}</p>
          {(!link || link.join) && recover}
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
              <li className="drive-card"><h2>{waiting ? t('Wait for approval', 'استنى الموافقة')
                : papersLater ? t('Add your papers when you can', 'ضيف أوراقك لما تقدر') : t('Add your papers before your first delivery', 'ضيف أوراقك قبل أول توصيلة')}</h2>
                {waiting && <p>{t('You can sign in now. Wait until the driver app confirms you can take deliveries.', 'تقدر تسجّل الدخول دلوقتي. استنى لحد ما تطبيق المندوب يأكّد إنك تقدر تستلم توصيلات.')}</p>}
                <ul><li>{t('National ID', 'بطاقة الرقم القومي')}</li><li>{t('Driving licence', 'رخصة القيادة')}</li><li>{t('Vehicle registration', 'رخصة المركبة')}</li></ul>
                <p>{papersLater
                  ? t('When you have your papers, press Verification documents in the app and send a photo of each. Check the app for your current status.', 'لما تبقى أوراقك معاك، اضغط «مستندات التحقق» في التطبيق وابعت صورة لكل واحدة. راجع حالة حسابك في التطبيق.')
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
            {link?.join && recover}
            <a href={help} target="_blank" rel="noopener noreferrer">{t('Message us on WhatsApp', 'كلّمنا على واتساب')}</a></aside>
        </>}
    </div>
  </main>;
}
