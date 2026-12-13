'use client';

import { useMerchantLanguage } from '../MerchantLanguage';
import { MerchantAuth } from '../MerchantShell';
import { safeDisplayError } from '@/lib/displayError';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { PartnerOverview } from '../onboarding/PartnerOverview';
import { LegalLinks } from '../LegalLinks';

export default function SignupPage() {
  const { text } = useMerchantLanguage();
  const router = useRouter();
  const supabase = createSupabaseBrowserClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function signUp() {
    setBusy(true);
    setError(null);
    const { data, error } = await supabase.auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: { emailRedirectTo: `${window.location.origin}/` },
    });
    setBusy(false);
    if (error) return setError(safeDisplayError(error, { fallback: text('Could not create your account. Please try again.', 'تعذّر إنشاء الحساب. حاول مرة أخرى.') }));
    // With email confirmation ON, no session exists yet — tell them to confirm.
    if (!data.session) {
      setPassword('');
      setNotice(text('Confirm your email using the link in your inbox. Check spam too. Then sign in to continue or recover an existing account.', 'افتح رابط تأكيد البريد من صندوق الوارد أو الرسائل غير المرغوب فيها، ثم سجّل الدخول للمتابعة أو استعادة حسابك.'));
      return;
    }
    router.replace('/');
  }

  return (
    <MerchantAuth title={text('Partner with Sharm Eats', 'انضم إلى مطاعم شرم إيتس')}>
      <p className="mb-4 text-sm text-ink2">
        {text('Confirm your email, then claim an existing listing or apply for a new restaurant.', 'أكّد بريدك، ثم اطلب إدارة مطعمك المسجّل أو قدّم طلبًا لإضافة مطعم جديد.')}
      </p>
      <div className="mb-5"><PartnerOverview /></div>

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

      {error && <p role="alert" className="mt-4 rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
      {notice && (
        <p role="status" className="mt-4 rounded-lg bg-greensoft px-3 py-2 text-sm text-green">{notice}</p>
      )}

      <p className="mt-6 text-center text-sm text-ink2">
        {text('Already a partner?', 'لديك حساب؟')} <Link className="font-medium text-accent hover:underline" href="/login">{text('Log in', 'تسجيل الدخول')}</Link>
      </p>

      <LegalLinks className="mt-6" />
    </MerchantAuth>
  );
}
