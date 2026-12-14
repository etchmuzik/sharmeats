import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from './MerchantLanguage';
import SignupPage from './signup/page';
import LoginPage from './login/page';
import ResetPasswordPage from './reset-password/page';

const auth = vi.hoisted(() => ({
  signUp: vi.fn(), resetPasswordForEmail: vi.fn(), onAuthStateChange: vi.fn(), updateUser: vi.fn(),
}));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ auth }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));

beforeEach(() => { vi.resetAllMocks(); localStorage.clear(); });
afterEach(() => { history.replaceState(null, '', '/'); localStorage.clear(); });

it('honors the Arabic signup URL and switches the entire form to English without submitting', async () => {
  history.replaceState(null, '', '/signup/?lang=ar');
  render(<MerchantLanguageProvider><SignupPage /></MerchantLanguageProvider>);
  expect(await screen.findByRole('main')).toHaveAttribute('dir', 'rtl');
  expect(screen.getByText(/السجل التجاري والبطاقة الضريبية/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'شروط الشركاء' })).toHaveAttribute('href', 'https://sharmeats.online/partner-terms');
  fireEvent.click(screen.getByRole('button', { name: 'English' }));
  expect(screen.getByText(/commercial registration, tax card and food licence/)).toBeVisible();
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

it('uses the merchant recovery route and neutral acknowledgement', async () => {
  auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  render(<MerchantLanguageProvider><LoginPage /></MerchantLanguageProvider>);
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.invalid' } });
  fireEvent.click(screen.getByRole('button', { name: 'Forgot password?' }));
  expect(await screen.findByRole('status')).toHaveTextContent(/If that email has an account/);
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
