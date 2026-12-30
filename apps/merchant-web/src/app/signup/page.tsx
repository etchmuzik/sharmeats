'use client';

import { useMerchantLanguage } from '../MerchantLanguage';
import { MerchantAuth } from '../MerchantShell';
import { hasErrorMarker } from '@/lib/displayError';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { PartnerOverview } from '../onboarding/PartnerOverview';
import { LegalLinks } from '../LegalLinks';

const feedbackCopy = {
  confirm: {
    en: 'Confirm your email using the link in your inbox. Check spam too. Then sign in to continue or recover an existing account.',
    ar: 'افتح رابط تأكيد البريد من صندوق الوارد أو الرسائل غير المرغوب فيها، ثم سجّل الدخول للمتابعة أو استعادة حسابك.',
  },
  resent: {
    en: 'If confirmation is still needed, check your inbox and spam folder for the new link.',
    ar: 'إذا كان حسابك ما زال بحاجة إلى التأكيد، راجع الوارد والرسائل غير المرغوب فيها للرابط الجديد.',
  },
  weak: { en: 'Use a stronger password and try again.', ar: 'استخدم كلمة مرور أقوى وحاول مرة أخرى.' },
  rate: { en: 'Too many attempts. Please wait a moment and try again.', ar: 'محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.' },
  failed: { en: 'Could not create your account. Please try again.', ar: 'تعذّر إنشاء الحساب. حاول مرة أخرى.' },
  resendFailed: { en: 'Could not resend the email. Try again shortly.', ar: 'تعذّرت إعادة إرسال البريد. حاول بعد قليل.' },
};

function authFeedback(error: unknown, fallback: 'failed' | 'resendFailed') {
  if (hasErrorMarker(error, 'RATE_LIMIT') || hasErrorMarker(error, 'TOO_MANY_REQUESTS')) return 'rate';
  if (hasErrorMarker(error, 'WEAK_PASSWORD')) return 'weak';
  return fallback;
}

export default function SignupPage() {
  const { text, language } = useMerchantLanguage();
  const router = useRouter();
  const supabase = createSupabaseBrowserClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<keyof typeof feedbackCopy | null>(null);
  const [notice, setNotice] = useState<'confirm' | 'resent' | null>(null);
  const [confirmationEmail, setConfirmationEmail] = useState('');
  const [cooldown, setCooldown] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setTimeout(() => setCooldown(false), 60_000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  async function signUp() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const address = email.trim().toLowerCase();
      const { data, error } = await supabase.auth.signUp({
        email: address,
        password,
        options: { emailRedirectTo: `${window.location.origin}/` },
      });
      if (error) { setError(authFeedback(error, 'failed')); return; }
      // With confirmation ON there is no session yet. Keep a recovery path
      // on this page rather than asking the owner to create another account.
      if (!data.session) {
        setConfirmationEmail(address);
        setPassword('');
        setNotice('confirm');
        setCooldown(true);
        return;
      }
      router.replace('/');
    } catch (e) {
      setError(authFeedback(e, 'failed'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function resendConfirmation() {
    if (inFlight.current || cooldown || !confirmationEmail) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup', email: confirmationEmail,
        options: { emailRedirectTo: `${window.location.origin}/` },
      });
      if (error) { setError(authFeedback(error, 'resendFailed')); return; }
      setNotice('resent');
      setCooldown(true);
    } catch (e) {
      setError(authFeedback(e, 'resendFailed'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function changeEmail() {
    setError(null);
    setNotice(null);
    setConfirmationEmail('');
    setPassword('');
    setCooldown(false);
  }

  return (
    <MerchantAuth title={text('Partner with Sharm Eats', 'انضم إلى مطاعم شرم إيتس')}>
      <p className="mb-4 text-sm text-ink2">
        {text('Confirm your email, then claim an existing listing or apply for a new restaurant.', 'أكّد بريدك، ثم اطلب إدارة مطعمك المسجّل أو قدّم طلبًا لإضافة مطعم جديد.')}
      </p>
      {!notice && <form className="merchant-fields" onSubmit={(event) => { event.preventDefault(); if (!busy) void signUp(); }}>
        <label htmlFor="email" className="block text-sm font-medium text-ink2">{text('Email', 'البريد الإلكتروني')}</label>
        <input
          type="email"
          required
          id="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={text('Business email', 'بريد المطعم الإلكتروني')}
          autoComplete="email"
          className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
        />
        <label htmlFor="password" className="block text-sm font-medium text-ink2">{text('Password', 'كلمة المرور')}</label>
        <input
          type="password"
          required
          minLength={8}
          id="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={text('Password (8+ characters)', 'كلمة المرور (٨ أحرف على الأقل)')}
          autoComplete="new-password"
          className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
        />
        <button
          disabled={busy || !email || password.length < 8}
          type="submit"
          className="w-full rounded-xl bg-accent py-3 font-semibold text-white disabled:opacity-50"
        >
          {busy ? text('Creating account…', 'جارٍ إنشاء الحساب…') : text('Create account', 'إنشاء حساب')}
        </button>
      </form>}

      {error && <p role="alert" className="mt-4 rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{feedbackCopy[error][language]}</p>}
      {notice && (
        <div className="mt-4 space-y-3">
          <div role="status" className="rounded-lg bg-greensoft px-3 py-2 text-sm text-green">
            <p>{feedbackCopy[notice][language]}</p>
            <p className="mt-1 break-all font-semibold" dir="ltr">{confirmationEmail}</p>
          </div>
          <Link href="/login" className="block rounded-xl bg-accent py-3 text-center font-semibold text-white">
            {text('Continue to sign in', 'متابعة لتسجيل الدخول')}
          </Link>
          <button type="button" disabled={busy || cooldown} onClick={() => void resendConfirmation()}
            className="w-full rounded-xl border border-line py-3 font-semibold text-ink disabled:opacity-50">
            {cooldown ? text('Resend available in a moment', 'يمكن إعادة الإرسال بعد قليل') :
              busy ? text('Sending…', 'جارٍ الإرسال…') : text('Resend confirmation email', 'أعد إرسال رسالة التأكيد')}
          </button>
          <button type="button" disabled={busy} onClick={changeEmail} className="w-full text-sm font-semibold text-accent">
            {text('Use a different email', 'استخدم بريدًا آخر')}
          </button>
        </div>
      )}

      <p className="mt-6 text-center text-sm text-ink2">
        {text('Already a partner?', 'لديك حساب؟')} <Link className="font-medium text-accent hover:underline" href="/login">{text('Log in', 'تسجيل الدخول')}</Link>
      </p>

      <p className="mt-4 text-center text-sm text-ink2">
        <a className="font-medium text-accent hover:underline"
          href={`https://wa.me/201116331112?text=${encodeURIComponent(text("Hello Sharm Eats, I need help with restaurant registration.", "مرحبًا شرم إيتس، أحتاج مساعدة في تسجيل مطعمي."))}`}
          target="_blank" rel="noopener noreferrer">
          {text('Need help registering? Contact us on WhatsApp', 'تحتاج مساعدة في تسجيل مطعمك؟ تواصل معنا على واتساب')}
        </a>
      </p>
      <section className="mt-6 border-t border-line pt-5">
        <h2 className="mb-2 text-sm font-bold text-ink">{text('What you need and what it costs', 'المطلوب والتكلفة')}</h2>
        <PartnerOverview />
      </section>
      <LegalLinks className="mt-6" />
    </MerchantAuth>
  );
}
