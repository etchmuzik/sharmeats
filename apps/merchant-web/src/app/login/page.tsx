'use client';

import { useMerchantLanguage } from '../MerchantLanguage';
import { MerchantAuth } from '../MerchantShell';
import { safeDisplayError } from '@/lib/displayError';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { LegalLinks } from '../LegalLinks';

export default function LoginPage() {
  const { text } = useMerchantLanguage();
  const router = useRouter();
  const supabase = createSupabaseBrowserClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function signIn() {
    setBusy(true);
    setError(null);
    setNotice(null);
    const { error } = await supabase.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });
    setBusy(false);
    if (error) return setError(safeDisplayError(error, {
      known: {
        EMAIL_NOT_CONFIRMED: text('Confirm your email using the link in your inbox or spam folder.', 'أكّد بريدك عبر الرابط في صندوق الوارد أو الرسائل غير المرغوب فيها.'),
        INVALID_CREDENTIALS: text('Check your email and password, or reset your password below.', 'راجع البريد وكلمة المرور أو أعد تعيين كلمة المرور بالأسفل.'),
      },
      fallback: text('Could not sign in. Please try again.', 'تأكد من البريد وكلمة المرور ثم حاول مرة أخرى.') }));
    router.replace('/');
    router.refresh();
  }

  // Send a reset email whose link returns to /reset-password on THIS dashboard,
  // where the recovery token is exchanged and a new password can be set. A
  // locked-out restaurant owner can now self-recover (previously impossible).
  async function sendReset() {
    const addr = email.trim().toLowerCase();
    if (!addr) {
      setError(text('Enter your email first, then tap “Forgot password”.', 'أدخل بريدك الإلكتروني أولاً ثم اضغط على «نسيت كلمة المرور؟».'));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const { error } = await supabase.auth.resetPasswordForEmail(addr, {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setBusy(false);
    if (error) return setError(safeDisplayError(error, { fallback: text('Could not send the reset email. Please try again.', 'تعذّر إرسال رابط التعيين. حاول مرة أخرى.') }));
    setNotice(text('If that email has an account, check its inbox and spam folder for a reset link.', 'لو البريد مسجّل، راجع الوارد والرسائل غير المرغوب فيها للعثور على رابط إعادة التعيين.'));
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

      {error && <p role="alert" className="mt-4 rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
      {notice && (
        <p role="status" className="mt-4 rounded-lg bg-greensoft px-3 py-2 text-sm text-green">{notice}</p>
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
