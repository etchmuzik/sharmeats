// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OpsShell } from './OpsShell';

const { rpc, profile, session, assurance, getUser, refreshSession, signOut, listen, router, path } = vi.hoisted(() => ({
  rpc: vi.fn(), profile: vi.fn(), session: vi.fn(), assurance: vi.fn(), getUser: vi.fn(), refreshSession: vi.fn(), signOut: vi.fn(), listen: vi.fn(),
  router: { replace: vi.fn(), refresh: vi.fn() }, path: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: path }));
vi.mock('@/lib/supabase/client', () => ({
  createSupabaseBrowserClient: () => ({
    rpc, auth: { getSession: session, getUser, refreshSession, signOut, onAuthStateChange: listen, mfa: { getAuthenticatorAssuranceLevel: assurance } },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: profile }) }) }),
  }),
}));
const allowed = { data: { role: 'admin', display_name: 'Assigned operator' }, error: null };
const outage = { data: null, error: { status: 503 } };

beforeEach(() => {
  vi.resetAllMocks();
  rpc.mockResolvedValue({ data:{ role:'admin',mfa_satisfied:true,capabilities:[] } });
  path.mockReturnValue('/');
  session.mockResolvedValue({ data: { session: { user: { id: 'operator' } } }, error: null });
  assurance.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null });
  profile.mockResolvedValue(allowed);
  getUser.mockResolvedValue({ data: { user: { id: 'operator' } }, error: null });
  signOut.mockResolvedValue({ error: null });
  listen.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function workspace() { return render(<OpsShell><input aria-label="Case reply" /></OpsShell>); }

it('keeps the focused page and its draft when the authenticated navigation becomes available', async () => {
  const role = Promise.withResolvers<typeof allowed>();
  profile.mockReturnValue(role.promise);
  workspace();
  const draft = screen.getByRole('textbox') as HTMLInputElement;
  draft.focus();
  draft.value = 'Reply in progress';
  expect(screen.queryByText('Skip to workspace')).toBeNull();
  await act(async () => role.resolve(allowed));
  expect(screen.getByText('Skip to workspace')).toBeTruthy();
  expect(screen.getByRole('textbox')).toBe(draft);
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe('Reply in progress');
});

it('preserves a draft, hides the old nav after a read outage, and recovers through localized retry', async () => {
  localStorage.setItem('dispatch-language', 'ar');
  workspace();
  await screen.findByText('انتقل إلى مساحة العمل');
  const draft = screen.getByRole('textbox') as HTMLInputElement;
  fireEvent.change(draft, { target: { value: 'رد قيد الكتابة' } });
  profile.mockRejectedValueOnce(new Error('Offline'));
  fireEvent(window, new Event('online'));
  const retry = await screen.findByRole('button', { name: 'إعادة المحاولة' });
  expect(retry.closest('[role="alert"]')?.getAttribute('dir')).toBe('rtl');
  expect(screen.queryByText('انتقل إلى مساحة العمل')).toBeNull();
  expect(signOut).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await screen.findByText('انتقل إلى مساحة العمل');
  expect(screen.getByRole('textbox')).toBe(draft);
  expect(draft.value).toBe('رد قيد الكتابة');
});

it('coalesces online and foreground checks, bounds automatic failures, and still allows an explicit retry', async () => {
  assurance.mockResolvedValue(outage);
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  workspace();
  await screen.findByRole('alert');
  for (let i = 0; i < 6; i++) {
    now += 4000;
    await act(async () => {
      fireEvent(window, new Event('online'));
      fireEvent(document, new Event('visibilitychange'));
    });
  }
  expect(session).toHaveBeenCalledTimes(4);
  expect(signOut).not.toHaveBeenCalled();
  assurance.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null });
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Skip to workspace');
  expect(session).toHaveBeenCalledTimes(5);
});

it('keeps an interrupted session read and an indeterminate assurance response recoverable', async () => {
  session.mockResolvedValueOnce({ data: { session: null }, error: { status: 500 } });
  assurance.mockResolvedValueOnce({ data: { currentLevel: null, nextLevel: null }, error: null });
  workspace();
  await screen.findByRole('alert');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(signOut).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  await act(async () => { fireEvent(window, new Event('online')); });
  expect(screen.getByText('Skip to workspace')).toBeTruthy();
});

it.each([
  ['absent', { data: { session: null }, error: null }, false],
  ['invalid refresh session', { data: { session: null }, error: { code: 'refresh_token_not_found' } }, true],
])('returns a confirmed %s session to login', async (_name, result, clearLocal) => {
  session.mockResolvedValue(result);
  workspace();
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login'));
  expect(signOut).toHaveBeenCalledTimes(clearLocal ? 1 : 0);
  expect(profile).not.toHaveBeenCalled();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('keeps an ambiguous API 401 recoverable unless the auth provider confirms an invalid session', async () => {
  profile.mockResolvedValue({ ...outage, status: 401 });
  getUser.mockResolvedValueOnce({ data: { user: { id: 'operator' } }, error: null })
    .mockResolvedValueOnce({ data: { user: null }, error: { code: 'session_expired' } });
  workspace();
  await screen.findByRole('alert');
  expect(signOut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login'));
  expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
});

it.each([{ role: 'customer', display_name: 'Guest' }, null])('keeps an unauthorized account out of the workspace', async data => {
  profile.mockResolvedValue({ data, error: null });
  workspace();
  await screen.findByText('This account has no access to operations.');
  expect(screen.queryByText('Skip to workspace')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(signOut).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
});

it.each([
  ['aal2', '/login', true], ['aal1', '/security', false],
])('keeps the genuine admin MFA redirect when next assurance is %s', async (nextLevel, redirect, clearLocal) => {
  assurance.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel }, error: null });
  workspace();
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith(redirect));
  expect(signOut).toHaveBeenCalledTimes(clearLocal ? 1 : 0);
  expect(screen.queryByText('Skip to workspace')).toBeNull();
});

it('keeps enrollment accessible on /security without privileged navigation', async () => {
  path.mockReturnValue('/security');
  assurance.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null });
  workspace();
  await waitFor(() => expect(assurance).toHaveBeenCalled());
  expect(screen.getByRole('textbox')).toBeTruthy();
  expect(screen.queryByText('Skip to workspace')).toBeNull();
  expect(router.replace).not.toHaveBeenCalled();
});

it('ignores a delayed prior account profile after sign-out', async () => {
  const delayed = Promise.withResolvers<typeof allowed>();
  profile.mockReturnValue(delayed.promise);
  workspace();
  await waitFor(() => expect(profile).toHaveBeenCalled());
  await act(async () => {
    listen.mock.calls[0][0]('SIGNED_OUT', null);
    delayed.resolve(allowed);
  });
  expect(router.replace).toHaveBeenCalledWith('/login');
  expect(screen.queryByText('Skip to workspace')).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('makes a stalled read retryable and discards its late result after a successful retry', async () => {
  vi.useFakeTimers();
  try {
    const stale = Promise.withResolvers<typeof allowed>();
    profile.mockReturnValueOnce(stale.promise);
    workspace();
    await act(async () => { await vi.advanceTimersByTimeAsync(12_001); });
    expect(screen.getByRole('alert')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
    expect(screen.getByText('Skip to workspace')).toBeTruthy();
    await act(async () => stale.resolve({ ...allowed, data: { role: 'customer', display_name: 'Stale' } }));
    expect(screen.getByText('Skip to workspace')).toBeTruthy();
    expect(signOut).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('refreshes a rejected access token before treating the sign-in as lost', async () => {
  profile.mockResolvedValueOnce({ ...outage, status: 401 });
  getUser.mockResolvedValueOnce({ error: { code: 'bad_jwt' }, data: { user: null } });
  refreshSession.mockResolvedValueOnce({ data: { session: { user: { id: 'operator' } } }, error: null });
  workspace();
  await screen.findByRole('alert');
  expect(refreshSession).toHaveBeenCalledOnce();
  expect(signOut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('Skip to workspace');
});

it('preserves the exact kitchen episode while redirecting to login', async () => {
  const review = '#review-429a7382-4867-4f99-a5a2-bec26513764d-3';
  history.replaceState(null, '', review);
  try {
    session.mockResolvedValue({ data: { session: null }, error: null });
    workspace();
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/login' + review));
  } finally {
    history.replaceState(null, '', '/');
  }
});

it('checks staff access again by itself and brings the sections back without a press', async () => {
  vi.useFakeTimers();
  try {
    profile.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(outage);
    workspace();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('alert')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
    expect(screen.getByText('Skip to workspace')).toBeTruthy();
    expect(profile).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

it('separates an unavailable permission check from verified reporting access', async () => {
  rpc.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({data:{role:'admin',mfa_satisfied:true,capabilities:['view_analytics']}});
  workspace();
  await screen.findByText('Could not check access to shift tools.');
  expect(screen.queryByText('Delivery operations')).toBeNull();
  fireEvent.click(screen.getByText('Try again'));
  await waitFor(()=>expect(screen.getAllByText('Delivery operations').length).toBeGreaterThan(0));
  expect(screen.queryByText('Shift handover')).toBeNull();
});

it('requires second factor confirmation for shift tools', async () => {
  rpc.mockResolvedValue({data:{role:'admin',mfa_satisfied:false,capabilities:['dispatch_orders']}});
  workspace();
  expect((await screen.findByText('Verify your account to use shift tools')).getAttribute('href')).toMatch(/^\/security\/?$/);
  expect(screen.queryByText('Shift handover')).toBeNull();
});
