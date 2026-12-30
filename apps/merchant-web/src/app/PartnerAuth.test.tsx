import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from './MerchantLanguage';
import SignupPage from './signup/page';
import LoginPage from './login/page';
import ResetPasswordPage from './reset-password/page';

const auth = vi.hoisted(() => ({
  signUp: vi.fn(), resend: vi.fn(), signInWithPassword: vi.fn(), resetPasswordForEmail: vi.fn(), onAuthStateChange: vi.fn(), updateUser: vi.fn(),
}));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ auth }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

beforeEach(() => { vi.resetAllMocks(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); history.replaceState(null, '', '/'); localStorage.clear(); });

it('honors the Arabic signup URL and switches the entire form to English without submitting', async () => {
  history.replaceState(null, '', '/signup/?lang=ar');
  render(<MerchantLanguageProvider><SignupPage /></MerchantLanguageProvider>);
  expect(await screen.findByRole('main')).toHaveAttribute('dir', 'rtl');
  expect(screen.getByText(/جهّز قائمة الطعام بالأسعار/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'شروط الشركاء' })).toHaveAttribute('href', 'https://sharmeats.online/partner-terms');
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.getByText(/Have your menu with prices in EGP and your payout details ready/)).toBeVisible();
  expect(screen.getByText(/15%.*12%.*prior written agreement/)).toBeVisible();
  expect(screen.getByText(/Sunday payout/)).toBeVisible();
  expect(auth.signUp).not.toHaveBeenCalled();
});

it('returns confirmation links to the merchant site and disables duplicate submissions', async () => {
  auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
  render(<MerchantLanguageProvider><SignupPage /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'Owner@Example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  expect(await screen.findByRole('status')).toHaveTextContent(/Confirm your email/);
  expect(auth.signUp).toHaveBeenCalledWith({ email: 'owner@example.invalid', password: 'fixture-only',
    options: { emailRedirectTo: window.location.origin + '/' } });
  expect(screen.queryByRole('button', { name: 'Create account' })).toBeNull();
});

it('translates the empty-email error without submitting a recovery request', () => {
  render(<MerchantLanguageProvider><LoginPage /></MerchantLanguageProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/Enter your email first/);
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/أدخل بريدك الإلكتروني/);
  expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
});

it('uses the current language when sign-in finishes after a language switch', async () => {
  auth.signInWithPassword.mockResolvedValue({ error: { code: 'invalid_credentials', message: 'private detail' } });
  render(<MerchantLanguageProvider><LoginPage /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/راجع البريد/);
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/Check your email and password/);
  expect(screen.getByRole('alert')).not.toHaveTextContent('private detail');
  expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
});

it('uses the merchant recovery route and neutral acknowledgement', async () => {
  auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  render(<MerchantLanguageProvider><LoginPage /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.invalid' } });
  fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
  expect(await screen.findByRole('status')).toHaveTextContent(/If that email has an account/);
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('status')).toHaveTextContent(/لو البريد مسجّل/);
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.getByRole('status')).toHaveTextContent(/If that email has an account/);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent(/Enter your email first/);
  expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  expect(auth.resetPasswordForEmail).toHaveBeenCalledWith('owner@example.invalid', {
    redirectTo: window.location.origin + '/reset-password',
  });
});

it('does not offer a password update for a shared-device login without a recovery event', () => {
  let receive: (event: string) => void = () => undefined;
  auth.onAuthStateChange.mockImplementation(callback => {
    receive = callback;
    return { data: { subscription: { unsubscribe: vi.fn() } } };
  });
  render(<MerchantLanguageProvider><ResetPasswordPage /></MerchantLanguageProvider>);
  act(() => receive('SIGNED_IN'));
  expect(screen.queryByLabelText('New password')).toBeNull();
  act(() => receive('PASSWORD_RECOVERY'));
  expect(screen.getByLabelText('New password')).toBeVisible();
  act(() => receive('SIGNED_OUT'));
  expect(screen.queryByLabelText('New password')).toBeNull();
  expect(auth.updateUser).not.toHaveBeenCalled();
});


it('provides a bilingual confirmation recovery path without creating another account', async () => {
  auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
  auth.resend.mockResolvedValue({ error: null });
  render(<MerchantLanguageProvider><SignupPage /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'Owner@Example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-only' } });
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create account' })); });
  expect(screen.getByRole('status')).toHaveTextContent('owner@example.invalid');
  expect(screen.getByRole('link', { name: 'Continue to sign in' })).toHaveAttribute('href', '/login');
  expect(screen.getByRole('button', { name: 'Resend available in a moment' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('status')).toHaveTextContent('افتح رابط تأكيد البريد');
  act(() => { vi.advanceTimersByTime(60_000); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'أعد إرسال رسالة التأكيد' })); });
  expect(auth.resend).toHaveBeenCalledWith({
    type: 'signup', email: 'owner@example.invalid', options: { emailRedirectTo: window.location.origin + '/' },
  });
  expect(screen.getByRole('status')).toHaveTextContent('إذا كان حسابك');
  expect(auth.signUp).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'استخدم بريدًا آخر' }));
  expect(screen.getByLabelText('كلمة المرور')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'إنشاء حساب' })).toBeDisabled();
});

it('recovers from a network exception with no secret or raw error in the form', async () => {
  auth.signUp.mockRejectedValueOnce(new Error('private detail'));
  render(<MerchantLanguageProvider><SignupPage /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.invalid' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'fixture-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not create your account');
  expect(screen.getByRole('alert')).not.toHaveTextContent('private detail');
  expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled();
});
