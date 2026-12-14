'use client';

import { useMerchantLanguage } from '../MerchantLanguage';
import Link from 'next/link';
import { MerchantAuth } from '../MerchantShell';
import { safeDisplayError } from '@/lib/displayError';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

/**
 * Reset-password landing for the recovery email link (merchant dashboard).
 *
 * The email link returns here with a recovery token in the URL. supabase-js
 * (detectSessionInUrl) consumes it and fires a PASSWORD_RECOVERY event, putting
 * the browser into a short-lived recovery session in which updateUser({password})
 * is allowed. We wait for that event, then let the user set a new password.
 *
 * Ported from the admin-web reset flow so a locked-out restaurant owner can
 * self-recover instead of contacting the platform.
 */
export default function ResetPasswordPage() {
  const { text } = useMerchantLanguage();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [expired, setExpired] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();
    // A session left on a shared kitchen device must never substitute for a recovery link.
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') setReady(true);
      if (event === 'SIGNED_OUT' || event === 'SIGNED_IN') setReady(false);
    });
    const wait = setTimeout(() => setExpired(true), 8000);
    return () => { clearTimeout(wait); sub.subscription.unsubscribe(); };
  }, []);

  async function submit() {
    if (!ready || busy || done) return;
    if (password.length < 8) {
      setError(text('Use at least 8 characters.', 'استخدم ٨ أحرف على الأقل.'));
      return;
    }
    if (password !== confirm) {
      setError(text('Passwords do not match.', 'كلمتا المرور غير متطابقتين.'));
      return;
    }
    setBusy(true);
    setError(null);
    const { error } = await createSupabaseBrowserClient().auth.updateUser({ password });
    setBusy(false);
    if (error) return setError(safeDisplayError(error, { fallback: text('Could not update your password. Please try again.', 'تعذّر تحديث كلمة المرور. حاول مرة أخرى.') }));
    setDone(true);
    setTimeout(() => router.replace('/'), 1500);
  }

  return (
    <MerchantAuth title={text('Set a new password', 'اختر كلمة مرور جديدة')}>
      {done ? (
        <p className="rounded-lg bg-greensoft px-3 py-3 text-center text-sm font-semibold text-green">
          {text('Password updated. Signing you in…', 'تم تحديث كلمة المرور. جارٍ تسجيل الدخول…')}
        </p>
      ) : !ready ? (
        <p className="text-center text-sm text-ink2">
          {expired
            ? text('This link is missing or expired.', 'رابط الاستعادة غير موجود أو منتهي الصلاحية.')
            : text('Checking the reset link from your email…', 'جارٍ التحقق من رابط الاستعادة المرسل إلى بريدك…')}
          {' '}<Link className="underline" href="/login">{text('Request a new link', 'اطلب رابطًا جديدًا')}</Link>
        </p>
      ) : (
        <div className="space-y-3">
          <label htmlFor="password" className="block text-sm font-medium text-ink2">{text('New password', 'كلمة المرور الجديدة')}</label>
          <input
            type="password"
            id="password"
          value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            autoComplete="new-password"
            className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
          />
          <label htmlFor="confirm" className="block text-sm font-medium text-ink2">{text('Confirm password', 'تأكيد كلمة المرور')}</label>
          <input
            type="password"
            id="confirm"
          value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="••••••••"
            autoComplete="new-password"
            className="w-full rounded-xl border border-line px-4 py-3 outline-none focus:border-accent"
            onKeyDown={(e) => e.key === 'Enter' && submit()}
          />
          <button
            disabled={busy || !password || !confirm}
            onClick={submit}
            className="w-full rounded-xl bg-accent py-3 font-semibold text-white disabled:opacity-50"
          >
            {busy ? text('Saving…', 'جارٍ الحفظ…') : text('Set new password', 'حفظ كلمة المرور')}
          </button>
        </div>
      )}

      {error && <p role="alert" className="mt-4 rounded-lg bg-redsoft px-3 py-2 text-sm text-red">{error}</p>}
    </MerchantAuth>
  );
}
