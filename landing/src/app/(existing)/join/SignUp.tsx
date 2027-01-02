'use client';

import { useEffect, useRef, useState } from 'react';
import { getSupabase } from '@/lib/supabase';
import { ZONES } from '@/data/zones';
import { mobileNumber, type RiderLanguage } from '../drive/riderApplicationModel';
import { choice, listedFrom, papers, REFUSED, startFrom, type Listed, type SignupKind } from './joinModel';

const VEHICLES = [['scooter', 'Scooter', 'سكوتر'], ['motorbike', 'Motorbike', 'موتوسيكل'], ['car', 'Car', 'عربية']] as const;
/** Supabase sends a number at most one code a minute. */
const WAIT = 60;
type Problem = keyof typeof REFUSED | 'details' | 'code' | 'send' | 'too_soon' | 'later';

/** A refusal as the short code the page has words for, from the function or the database. */
async function refusal(error: unknown, listed?: (places: Listed[]) => void): Promise<string | null> {
  const context = (error as { context?: Response } | null)?.context;
  let code = (error as { message?: string } | null)?.message ?? '';
  if (context && typeof context.json === 'function') {
    try { const body = (await context.json()) as { error?: string }; code = body.error ?? ''; listed?.(listedFrom(body)); } catch { return null; }
  }
  code = code.toLowerCase();
  return code in REFUSED ? code : null;
}

/**
 * From a few details to a working login, in one sitting. The number is confirmed
 * with the WhatsApp code that customers sign in with. Restaurants, drivers and
 * shops go on to /start with their own link. A cook or chef has applied, and
 * carries on in the app with the same number.
 */
export default function SignUp({ kind, lang, onNoCode }: { kind: SignupKind; lang: RiderLanguage; onNoCode: () => void }) {
  const [form, setForm] = useState({ name: '', shop: '', phone: '', area: '', address: '', vehicle: '', plate: '', about: '', meals: kind === 'home_cook', chef: kind === 'private_chef', licensed: false, consent: false });
  const [step, setStep] = useState<'details' | 'code' | 'applied'>('details');
  const [code, setCode] = useState('');
  const [confirmed, setConfirmed] = useState('');
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [listed, setListed] = useState<Listed[]>([]);
  const inFlight = useRef(false);
  const codeField = useRef<HTMLInputElement>(null);
  const t = (en: string, ar: string) => lang === 'ar' ? ar : en;
  const cook = kind === 'home_cook' || kind === 'private_chef', driver = kind === 'driver', shop = !cook && !driver;
  const mobile = mobileNumber(form.phone);
  const set = (change: Partial<typeof form>) => setForm(now => ({ ...now, ...change }));

  useEffect(() => { if (left > 0) { const timer = setTimeout(() => setLeft(left - 1), 1000); return () => clearTimeout(timer); } }, [left]);
  useEffect(() => { if (step === 'code') codeField.current?.focus(); }, [step]);

  function complete(): boolean {
    const name = form.name.trim(), place = form.shop.trim();
    return !!mobile && form.consent && name.length >= 2 && name.length <= 80
      && (driver ? !!form.vehicle && form.plate.trim().length >= 2 && form.licensed : !!form.area)
      && (!shop || place.length >= 2 && place.length <= 120 && form.address.trim().length >= 5)
      && (!cook || form.meals || form.chef);
  }

  async function run(work: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setProblem(null);
    try { await work(); } catch { setProblem('later'); } finally { inFlight.current = false; setBusy(false); }
  }

  async function send() {
    const { error } = await getSupabase().auth.signInWithOtp({ phone: mobile!, options: { data: { locale: lang } } });
    if (error) { setProblem(error.status === 429 ? 'too_soon' : 'send'); return; }
    setCode(''); setStep('code'); setLeft(WAIT);
  }

  /** Sends the details as the person who confirmed the number. Safe to repeat. */
  async function finish(different = false) {
    const db = getSupabase();
    if (cook) {
      const { error } = await db.rpc('kitchen_apply', { p_data: { name: form.name.trim(), area: ZONES.find(zone => zone.id === form.area)?.en ?? form.area,
        bio: form.about.trim(), offers_meals: form.meals, offers_chef: form.chef } });
      if (error) { setStep('details'); setProblem(await refusal(error) ?? 'later'); return; }
      await db.auth.signOut({ scope: 'local' }).catch(() => undefined);
      setStep('applied');
      return;
    }
    const details = driver
      ? { name: form.name.trim(), vehicle: form.vehicle, plate: form.plate.trim(), licensed: form.licensed, consent: true }
      : { name: form.name.trim(), shop: form.shop.trim(), area: form.area, address: form.address.trim(), consent: true, ...(different ? { different: true } : {}) };
    const { data, error } = await db.functions.invoke('partner-join', { body: { kind, details } });
    const start = error ? null : startFrom(data);
    if (!start || start.kind !== (driver ? 'driver' : 'restaurant')) {
      const why = error ? await refusal(error, setListed) : null;
      if (why === 'phone_not_confirmed') setConfirmed('');
      setStep('details'); setProblem(why ?? 'later');
      return;
    }
    await db.auth.signOut({ scope: 'local' }).catch(() => undefined);
    // Keep the recovery path and the decision for this driver with this link,
    // out of query strings and separate from the next person using this tab.
    const wait = driver ? `&waits=${start.waits ? 1 : 0}` : '';
    window.location.assign(`/start/?lang=${lang}#${start.kind}=${start.token}&join=${kind}${wait}`);
    await new Promise(() => {}); // stays busy until the next page is there
  }

  const next = () => run(async () => {
    if (!complete()) { setProblem('details'); return; }
    if (confirmed && confirmed === mobile) await finish(); else await send();
  });
  const confirm = (typed: string) => run(async () => {
    const digits = typed.replace(/[٠-٩۰-۹]/g, c => String(c.charCodeAt(0) % 16)).replace(/\D/g, '');
    if (digits.length !== 6) { setProblem('code'); return; }
    const { data, error } = await getSupabase().auth.verifyOtp({ phone: mobile!, token: digits, type: 'sms' });
    if (error || !data.session) { setProblem(error && error.status !== undefined && error.status >= 500 ? 'later' : 'code'); return; }
    setConfirmed(mobile!);
    await finish();
  });

  const words: Record<Exclude<Problem, keyof typeof REFUSED>, string> = {
    details: driver ? t('Check your name, number, vehicle, plate and both ticks.', 'راجع اسمك ورقمك والمركبة واللوحة وعلامتين الموافقة.')
      : cook ? t('Check your name, number, area, what you offer and your consent.', 'راجع اسمك ورقمك والمنطقة والخدمة والموافقة.')
        : t('Check the names, number, area, address and your consent.', 'راجع الأسماء والرقم والمنطقة والعنوان والموافقة.'),
    code: t('That code didn’t work. Check it, or send a new one.', 'الكود مش صحيح. راجعه أو اطلب كود جديد.'),
    send: t('We couldn’t send the code. Check the number and try again.', 'مقدرناش نبعت الكود. راجع الرقم وجرّب تاني.'),
    too_soon: t('Wait a minute, then ask for a new code.', 'استنى دقيقة وبعدين اطلب كود جديد.'),
    later: t('We couldn’t finish this right now. Press again: nothing is made twice.', 'مقدرناش نكمّل دلوقتي. اضغط تاني، مفيش حاجة هتتسجّل مرتين.'),
  };
  const field = (key: 'name' | 'shop' | 'phone' | 'address' | 'plate', label: string, extra: React.InputHTMLAttributes<HTMLInputElement>) => <>
    <label htmlFor={`join-${key}`}>{label}</label>
    <input id={`join-${key}`} required value={form[key]} onChange={e => set({ [key]: e.target.value })} {...extra} />
  </>;
  const tick = (key: 'licensed' | 'consent' | 'meals' | 'chef', label: React.ReactNode) => <label className="drive-consent" key={key}>
    <input id={`join-${key}`} type="checkbox" checked={form[key]} onChange={e => set({ [key]: e.target.checked })} /><span>{label}</span></label>;
  const privacy = driver ? '/privacy-driver/' : '/privacy-restaurant/';
  const manage = `https://merchant.sharmeats.online/signup/?lang=${lang}`;
  const alert = problem === 'maybe_listed' ? <div role="alert" className="join-listed">
    <p>{REFUSED.maybe_listed[lang]}</p>
    <ul>{listed.map(place => <li key={place.name + place.area}><bdi>{place.name}</bdi>{' · '}{ZONES.find(zone => zone.id === place.area)?.[lang] ?? place.area}</li>)}</ul>
    <a className="drive-primary join-button" href={manage}>{t('Yes, ask to manage it', 'أيوه، اطلب إدارته')}</a>
    <p className="drive-note">{t('You make a login there, find it by name and send a request. We check with the restaurant, then it is yours.', 'هتعمل حساب هناك، تلاقيه بالاسم وتبعت طلب. بنتأكد مع المطعم وبعدها يبقى معاك.')}</p>
    <button className="drive-link" type="button" disabled={busy} onClick={() => void run(async () => { if (!complete()) { setProblem('details'); return; } await finish(true); })}>{t('No, mine is a different place', 'لا، مكاني مختلف')}</button>
  </div> : problem && <p role="alert" className="drive-error">{problem in REFUSED ? REFUSED[problem][lang] : words[problem as keyof typeof words]}
    {problem === 'already_listed' && kind === 'restaurant' && <> <a className="start-again" href={manage}>{t('Ask to manage it', 'اطلب إدارته')}</a></>}</p>;

  if (step === 'applied') return <div role="status">
    <h2 id="join-card">{t('Your application is in', 'طلبك وصلنا')}</h2>
    <p className="join-kind">{choice(kind).name[lang]}</p>
    <p className="drive-card-lead">{papers[lang]}</p>
    <p className="drive-card-lead">{t('Get the Sharm Eats app and sign in with this same number to see your application.', 'نزّل تطبيق شرم إيتس وسجّل الدخول بنفس الرقم عشان تشوف طلبك.')}</p>
    <a className="drive-primary join-button" href={lang === 'ar' ? '/ar/cook/' : '/cook/'}>{t('Get the app', 'نزّل التطبيق')}</a>
  </div>;

  if (step === 'code') return <>
    <h2 id="join-card">{t('Enter the code', 'اكتب الكود')}</h2>
    <p className="drive-card-lead">{t('We sent six digits on WhatsApp to ', 'بعتنا ٦ أرقام على واتساب لرقم ')}<bdi dir="ltr">{mobile}</bdi></p>
    <form noValidate onSubmit={e => { e.preventDefault(); void confirm(code); }}>
      <label htmlFor="join-code">{t('Code', 'الكود')}</label>
      <input id="join-code" ref={codeField} dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} disabled={busy}
        onChange={e => { setCode(e.target.value); if (e.target.value.trim().length === 6) void confirm(e.target.value); }} />
      <button className="drive-primary" type="submit" disabled={busy}>{busy ? t('One moment…', 'لحظة واحدة…') : t('Continue', 'كمّل')}</button>
    </form>
    {alert}
    <button className="drive-link" type="button" disabled={busy || left > 0} onClick={() => void run(send)}>{left > 0 ? t(`Send a new code in ${left}s`, `كود جديد بعد ${left} ثانية`) : t('Send a new code', 'ابعت كود جديد')}</button>
    <button className="drive-link" type="button" disabled={busy} onClick={() => { setProblem(null); setStep('details'); }}>{t('Change my details', 'عدّل بياناتي')}</button>
    <button className="drive-link" type="button" data-join="no-code" disabled={busy} onClick={onNoCode}>{t('I don’t get a code', 'الكود مش بيوصلني')}</button>
  </>;

  return <>
    <h2 id="join-card">{choice(kind).name[lang]}</h2>
    <p className="drive-card-lead">{cook ? papers[lang] : choice(kind).note[lang]}</p>
    <form noValidate onSubmit={e => { e.preventDefault(); void next(); }}>
      {shop && field('shop', kind === 'restaurant' ? t('Restaurant or café name', 'اسم المطعم أو الكافيه') : t('Shop name', 'اسم المتجر'), { maxLength: 120 })}
      {field('name', cook ? t('Name customers will see', 'الاسم اللي العملاء هيشوفوه') : t('Your name', 'اسمك'), { autoComplete: 'name', maxLength: 80 })}
      {field('phone', t('Your mobile with WhatsApp', 'رقم موبايلك اللي عليه واتساب'), { type: 'tel', inputMode: 'tel', autoComplete: 'tel', maxLength: 40, placeholder: '01XXXXXXXXX', dir: 'ltr' })}
      {!driver && <><label htmlFor="join-area">{t('Area', 'المنطقة')}</label>
        <select id="join-area" required value={form.area} onChange={e => set({ area: e.target.value })}>
          <option value="">{t('Choose an area', 'اختار المنطقة')}</option>
          {ZONES.map(zone => <option key={zone.id} value={zone.id}>{zone[lang]}</option>)}
        </select></>}
      {shop && field('address', t('Street or a landmark', 'الشارع أو علامة مميزة'), { autoComplete: 'street-address', maxLength: 300 })}
      {driver && <><label htmlFor="join-vehicle">{t('Vehicle', 'نوع المركبة')}</label>
        <select id="join-vehicle" required value={form.vehicle} onChange={e => set({ vehicle: e.target.value })}>
          <option value="">{t('Choose your vehicle', 'اختار نوع المركبة')}</option>
          {VEHICLES.map(([id, en, ar]) => <option key={id} value={id}>{t(en, ar)}</option>)}
        </select>
        {field('plate', t('Plate number', 'رقم اللوحة'), { maxLength: 20 })}</>}
      {cook && <><label htmlFor="join-about">{t('About your cooking (optional)', 'عن أكلك (اختياري)')}</label>
        <textarea id="join-about" rows={3} maxLength={500} value={form.about} onChange={e => set({ about: e.target.value })} />
        {tick('meals', t('I cook meals at home', 'بطبخ أكل في البيت'))}{tick('chef', t('I cook at the customer’s place', 'بطبخ عند العميل'))}</>}
      {driver && tick('licensed', t('I have a valid driving licence and registration for this vehicle, and I will show them when asked.', 'معايا رخصة قيادة ورخصة للمركبة دي وساريين، وهوريهم لما تطلبوهم.'))}
      {tick('consent', <>{t('Sharm Eats can save my details and contact me about this. I have read the ', 'شرم إيتس تقدر تحفظ بياناتي وتتواصل معايا بخصوص ده. قرأت ')}<a href={privacy} target="_blank" rel="noopener noreferrer">{t('privacy policy.', 'سياسة الخصوصية.')}</a>{!driver && t('', ' الصفحة مكتوبة بالإنجليزي.')}</>)}
      <button className="drive-primary" type="submit" disabled={busy}>{busy ? t('One moment…', 'لحظة واحدة…')
        : confirmed && confirmed === mobile ? t('Continue', 'كمّل') : t('Send me a WhatsApp code', 'ابعتلي كود على واتساب')}</button>
    </form>
    {alert}
    <p className="drive-note">{t('The code also opens your Sharm Eats customer account for this number.', 'الكود كمان بيفتح حساب العميل بتاعك في شرم إيتس بنفس الرقم.')}</p>
  </>;
}
