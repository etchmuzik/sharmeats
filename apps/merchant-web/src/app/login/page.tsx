'use client';

import { useMerchantLanguage } from '../MerchantLanguage';
import { MerchantAuth } from '../MerchantShell';
import { hasErrorMarker } from '@/lib/displayError';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { LegalLinks } from '../LegalLinks';

// Keep a single message key so existing and in-flight feedback follows the language switch.
const feedbackCopy = {
  linkEnded: {
    en: 'This link has ended. Sign in with the email and password you saved, or ask us for a new link.',
    ar: 'انتهى هذا الرابط. سجّل الدخول بالبريد وكلمة المرور التي حفظتها أو اطلب منا رابطًا جديدًا.',
  },
  missingEmail: {
    en: 'Enter your email first, then tap “Forgot password”.',
    ar: 'أدخل بريدك الإلكتروني أولاً ثم اضغط على «نسيت كلمة المرور؟».',
  },
  confirmEmail: {
    en: 'Confirm your email using the link in your inbox or spam folder.',
    ar: 'أكّد بريدك عبر الرابط في صندوق الوارد أو الرسائل غير المرغوب فيها.',
  },
  invalidCredentials: {
    en: 'Check your email and password, or reset your password below.',
    ar: 'راجع البريد وكلمة المرور أو أعد تعيين كلمة المرور بالأسفل.',
  },
  tooManyAttempts: {
    en: 'Too many attempts. Please wait a moment and try again.',
    ar: 'محاولات كثيرة. انتظر قليلًا ثم حاول مرة أخرى.',
  },
  signInFailed: {
    en: 'Could not sign in. Please try again.',
    ar: 'تأكد من البريد وكلمة المرور ثم حاول مرة أخرى.',
  },
  resetFailed: {
    en: 'Could not send the reset email. Please try again.',
    ar: 'تعذّر إرسال رابط التعيين. حاول مرة أخرى.',
  },
  resetSent: {
    en: 'If that email has an account, check its inbox and spam folder for a reset link.',
    ar: 'لو البريد مسجّل، راجع الوارد والرسائل غير المرغوب فيها للعثور على رابط إعادة التعيين.',
  },
};

function authError(error: unknown, fallback: 'signInFailed' | 'resetFailed') {
  if (hasErrorMarker(error, 'RATE_LIMIT') || hasErrorMarker(error, 'TOO_MANY_REQUESTS')) return 'tooManyAttempts';
  if (fallback === 'signInFailed') {
    if (hasErrorMarker(error, 'EMAIL_NOT_CONFIRMED')) return 'confirmEmail';
    if (hasErrorMarker(error, 'INVALID_CREDENTIALS') || hasErrorMarker(error, 'INVALID_LOGIN_CREDENTIALS')) return 'invalidCredentials';
  }
  return fallback;
}

export default function LoginPage() {
  const { language, text } = useMerchantLanguage();
  const router = useRouter();
  const supabase = createSupabaseBrowserClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<keyof typeof feedbackCopy | null>(null);
  const message = feedback && feedbackCopy[feedback][language];

  // The private link from sharmeats.com/start signs its owner in once. The secret
  // travels after the #, and leaves the address bar before anything else.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const token = /^#start=([0-9a-f]{40})$/.exec(window.location.hash)?.[1];
    if (!token) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    setBusy(true);
    void (async () => {
      try {
        // Someone already signed in here keeps their own session.
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) {
          const { data, error } = await supabase.functions.invoke('partner-start', { body: { token } });
          const own = data as { login?: string; password?: string } | null;
          if (error || !own?.login || !own.password) {
            setFeedback((error as { context?: Response } | null)?.context?.status === 410 ? 'linkEnded' : 'signInFailed');
            return;
          }
          const signed = await supabase.auth.signInWithPassword({ email: own.login, password: own.password });
          if (signed.error) { setEmail(own.login); setFeedback(authError(signed.error, 'signInFailed')); return; }
        }
        router.replace('/');
        router.refresh();
      } catch { setFeedback('signInFailed'); } finally { setBusy(false); }
    })();
  // Reads this page's first address only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function signIn() {
    setBusy(true);
    setFeedback(null);
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });
    setBusy(false);
    if (error) return setFeedback(authError(error, 'signInFailed'));
    router.replace('/');
    router.refresh();
  }

  // Send a reset email whose link returns to /reset-password on THIS dashboard,
  // where the recovery token is exchanged and a new password can be set. A
  // locked-out restaurant owner can now self-recover (previously impossible).
  async function sendReset() {
    const addr = email.trim().toLowerCase();
    if (!addr) return setFeedback('missingEmail');
    setBusy(true);
    setFeedback(null);
    const { error } = await supabase.auth.resetPasswordForEmail(addr, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setBusy(false);
    setFeedback(error ? authError(error, 'resetFailed') : 'resetSent');
  }

  return (
    <MerchantAuth title={text('Sign in to your kitchen', 'تسجيل الدخول للمطعم')}>
      <form className="merchant-fields" onSubmit={(event) => { event.preventDefault(); if (!busy) void signIn(); }}>
        <label htmlFor="email" className="block text-sm font-medium text-ink2">{text('Email', 'البريد الإلكتروني')}</label>
        <input
          type="email"
          required
          id="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="owner@restaurant.com"
          autoComplete="username"
          className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
        />
        <label htmlFor="password" className="block text-sm font-medium text-ink2">{text('Password', 'كلمة المرور')}</label>
        <input
          type="password"
          required
          id="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="••••••••"
          autoComplete="current-password"
          className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
        />
        <button
          disabled={busy || !email || !password}
          type="submit"
          className="w-full rounded-xl bg-accent py-3 font-semibold text-white disabled:opacity-50"
        >
          {busy ? text('Signing in…', 'جارٍ تسجيل الدخول…') : text('Sign in', 'تسجيل الدخول')}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={sendReset}
          className="w-full text-center text-sm font-medium text-ink2 hover:text-accent disabled:opacity-50"
        >
          {text('Forgot password?', 'نسيت كلمة المرور؟')}
        </button>
      </form>

      {feedback === 'resetSent' ? (
        <p role="status" className="mt-4 rounded-lg bg-greensoft px-3 py-2 text-sm text-green">{message}</p>
      ) : message && (
        <p role="alert" className="mt-4 rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{message}</p>
      )}

      <p className="mt-4 text-center text-sm text-ink2">
        {text('New restaurant?', 'مطعم جديد؟')}{' '}
        <Link className="underline" href="/signup">
          {text('Partner with Sharm Eats', 'سجّل مطعمك في شرم إيتس')}
        </Link>
      </p>

      <LegalLinks className="mt-6" />
    </MerchantAuth>
  );
}
