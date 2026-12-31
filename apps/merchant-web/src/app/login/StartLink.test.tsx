import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MerchantLanguageProvider } from '../MerchantLanguage';
import LoginPage from './page';

const auth = vi.hoisted(() => ({ getSession: vi.fn(), signInWithPassword: vi.fn(), resetPasswordForEmail: vi.fn() }));
const invoke = vi.hoisted(() => vi.fn());
const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => ({ auth, functions: { invoke } }) }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

const token = 'a1b2'.repeat(10);
const open = (hash: string) => {
  window.history.replaceState(null, '', `/login/?lang=en${hash}`);
  render(<MerchantLanguageProvider><LoginPage /></MerchantLanguageProvider>);
};
beforeEach(() => {
  localStorage.clear();
  for (const mock of [auth.getSession, auth.signInWithPassword, invoke, router.replace, router.refresh]) mock.mockReset();
  auth.getSession.mockResolvedValue({ data: { session: null } });
});

it('signs the owner in from their private link and takes the secret out of the address', async () => {
  invoke.mockResolvedValue({ data: { login: 'owner@example.test', password: 'made-up' }, error: null });
  auth.signInWithPassword.mockResolvedValue({ error: null });
  open(`#start=${token}`);
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
  expect(invoke).toHaveBeenCalledExactlyOnceWith('partner-start', { body: { token } });
  expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: 'owner@example.test', password: 'made-up' });
  expect(window.location.hash).toBe('');
});

it('says so when the link has ended, and leaves the normal form', async () => {
  invoke.mockResolvedValue({ data: null, error: { context: { status: 410 } } });
  open(`#start=${token}`);
  expect(await screen.findByText(/This link has ended/)).toBeVisible();
  expect(auth.signInWithPassword).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
});

it('never replaces someone who is already signed in, and ignores anything else after the #', async () => {
  auth.getSession.mockResolvedValue({ data: { session: { user: { id: 'other' } } } });
  open(`#start=${token}`);
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
  expect(invoke).not.toHaveBeenCalled();
  router.replace.mockReset();
  open('#start=nonsense');
  expect(invoke).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
});
