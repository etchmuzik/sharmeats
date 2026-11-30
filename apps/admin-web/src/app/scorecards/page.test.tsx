// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ScorecardsPage from './page';

const mocks = vi.hoisted(() => {
  const profile = vi.fn(), assurance = vi.fn(), rpc = vi.fn();
  const router = { replace: vi.fn(), refresh: vi.fn() };
  const client = { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }), getSession: async () => ({ data: { session: { user: { id: 'staff' } } } }),
    mfa: { getAuthenticatorAssuranceLevel: assurance } },
    from: () => ({ select: () => ({ eq: () => ({ single: profile }) }) }), rpc };
  return { client, router, profile, assurance, rpc };
});
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/lib/supabase/client', () => ({ createSupabaseBrowserClient: () => mocks.client }));
const row = (name: string) => ({ restaurant_id: name, restaurant_name: name, orders: 5, acceptance_rate: 1,
  reject_rate: 0, cancel_rate: 0, on_time_rate: null, avg_prep_minutes: null, avg_food_rating: 4.2 });
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  mocks.profile.mockResolvedValue({ data: { role: 'admin' } });
  mocks.assurance.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('never paints a transport failure as an empty report and retries the selected period on reconnect', async () => {
  const network = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  mocks.rpc.mockResolvedValueOnce({ error: { message: 'Read failed' } }).mockResolvedValue({ data: [row('Coral Kitchen')] });
  render(<ScorecardsPage />);
  await screen.findByText('Could not refresh this report. Try again.');
  expect(screen.queryByText('No restaurant orders in this period.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Coral Kitchen');
  network.mockReturnValue(false);
  fireEvent(window, new Event('offline'));
  expect(screen.getByText('Coral Kitchen')).toBeTruthy();
  expect(screen.getByText(/Offline/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '7 days' }));
  expect(screen.queryByText('Coral Kitchen')).toBeNull();
  network.mockReturnValue(true);
  fireEvent(window, new Event('online'));
  await screen.findByText('Coral Kitchen');
  expect(mocks.rpc).toHaveBeenLastCalledWith('all_restaurant_scorecards', { p_days: 7 });
});

it('discards a late response for an old filter and localizes missing measurements', async () => {
  const slow = Promise.withResolvers<{ data: ReturnType<typeof row>[] }>();
  mocks.rpc.mockReturnValueOnce(slow.promise).mockResolvedValue({ data: [row('New filter')] });
  render(<ScorecardsPage />);
  await waitFor(() => expect(mocks.rpc).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole('button', { name: '90 days' }));
  await screen.findByText('New filter');
  await act(async () => slow.resolve({ data: [row('Obsolete filter')] }));
  expect(screen.queryByText('Obsolete filter')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
  expect(screen.getByRole('main').getAttribute('dir')).toBe('rtl');
  expect(screen.getByRole('button', { name: /٩٠/ }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getAllByText('لا تتوفر نتيجة مقاسة')).toHaveLength(2);
});

it('hides previous admin data when the session needs MFA enrollment', async () => {
  mocks.rpc.mockResolvedValue({ data: [row('Protected result')] });
  render(<ScorecardsPage />);
  await screen.findByText('Protected result');
  mocks.assurance.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('Admin access required');
  expect(screen.queryByText('Protected result')).toBeNull();
  expect(mocks.router.replace).toHaveBeenCalledWith('/security');
  expect(mocks.rpc).toHaveBeenCalledOnce();
});
