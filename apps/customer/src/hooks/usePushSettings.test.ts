import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePushSettings } from './usePushSettings';

const ui = vi.hoisted(() => ({
  permission: vi.fn(), request: vi.fn(), sendTest: vi.fn(),
  session: { hydrated: true, isSignedIn: true, phone: 'verified', favoriteIdentityVersion: 1 },
  result: undefined as { owner: number; status: string } | undefined,
  blur: undefined as (() => void) | undefined,
  change: undefined as ((state: string) => void) | undefined,
  notice: null as string | null, busy: false,
  requesting: { current: false }, version: { current: 0 },
}));

vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => () => void) => { if (!ui.blur) ui.blur = effect(); },
}));
vi.mock('react', () => ({
  useCallback: (cb: unknown) => cb,
  useEffect: (effect: () => void) => effect(),
  useRef: (initial: unknown) => initial === false ? ui.requesting : ui.version,
  useState: (initial: unknown) => initial === undefined
    ? [ui.result, (next: typeof ui.result) => { ui.result = next; }]
    : initial === null
    ? [ui.notice, (next: string | null) => { ui.notice = next; }]
    : [ui.busy, (next: boolean) => { ui.busy = next; }],
}));
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_: string, listener: typeof ui.change) => {
      ui.change = listener;
      return { remove: () => { ui.change = undefined; } };
    },
  },
}));
vi.mock('../data', () => ({ isBackendLive: true }));
vi.mock('../store/session', () => ({
  useSession: Object.assign((pick: (s: typeof ui.session) => unknown) => pick(ui.session), { getState: () => ui.session }),
}));
vi.mock('../lib/push', () => ({
  getPermissionDecision: ui.permission, requestPushPermission: ui.request, testPushOnDevice: ui.sendTest,
}));

beforeEach(() => {
  vi.useFakeTimers();
  ui.sendTest.mockReset().mockResolvedValue('queued');
  ui.result = undefined;
  ui.session = { hydrated: true, isSignedIn: true, phone: 'verified', favoriteIdentityVersion: 1 };
  ui.notice = null;
  ui.busy = false;
  ui.permission.mockReset().mockResolvedValue('may_prompt');
  ui.request.mockReset();
  ui.requesting.current = false;
  ui.version.current = 0;
});
afterEach(() => {
  vi.useRealTimers();
  ui.blur?.();
  ui.blur = undefined;
});

it('offers a deliberate action after skipping the primer, without prompting on open or resume', async () => {
  usePushSettings();
  await Promise.resolve();
  ui.change?.('active');
  await Promise.resolve();
  expect(ui.request).not.toHaveBeenCalled();
  const screen = usePushSettings();
  expect(screen.notice).toBe('ask');
  ui.request.mockResolvedValue(true);
  ui.permission.mockResolvedValue('register');
  const request = screen.enable();
  expect(usePushSettings().busy).toBe(true);
  ui.change?.('active');
  await screen.enable();
  await request;
  expect(ui.request).toHaveBeenCalledExactlyOnceWith('settings');
  expect(usePushSettings()).toMatchObject({ busy: false, notice: null });
});

it('respects denial and checks again when the customer returns from OS settings', async () => {
  usePushSettings();
  await Promise.resolve();
  ui.request.mockResolvedValue(false);
  ui.permission.mockResolvedValue('settings_only');
  await usePushSettings().enable();
  expect(usePushSettings().notice).toBe('blocked');
  await usePushSettings().enable();
  ui.permission.mockResolvedValue('register');
  ui.change?.('active');
  await Promise.resolve();
  expect(usePushSettings().notice).toBeNull();
  expect(ui.request).toHaveBeenCalledOnce();
});

it('offers a manual retry if the OS granted permission but registration failed', async () => {
  usePushSettings();
  await Promise.resolve();
  ui.request.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  ui.permission.mockResolvedValue('register');
  await usePushSettings().enable();
  expect(usePushSettings().notice).toBe('retry');
  await usePushSettings().enable();
  expect(usePushSettings().notice).toBeNull();
});

it.each(['register', 'unsupported'])('leaves the action hidden for %s', async decision => {
  ui.permission.mockResolvedValue(decision);
  usePushSettings();
  await Promise.resolve();
  expect(usePushSettings().notice).toBeNull();
  await usePushSettings().enable();
  expect(ui.request).not.toHaveBeenCalled();
});

it('tests only on a deliberate press and prevents duplicates while pending or cooling down', async () => {
  ui.permission.mockResolvedValue('register');
  expect(usePushSettings().canTest).toBe(false);
  await Promise.resolve();
  ui.change?.('active');
  await Promise.resolve();
  expect(ui.sendTest).not.toHaveBeenCalled();
  const screen = usePushSettings();
  expect(screen.canTest).toBe(true);
  const first = screen.test();
  expect(usePushSettings().busy).toBe(true);
  await screen.test();
  await first;
  expect(usePushSettings()).toMatchObject({ busy: false, coolingDown: true, testResult: 'queued' });
  await usePushSettings().test();
  expect(ui.sendTest).toHaveBeenCalledOnce();
  expect(ui.request).not.toHaveBeenCalled();
  vi.advanceTimersByTime(60_000);
  expect(usePushSettings()).toMatchObject({ coolingDown: false, testResult: null });
});

it.each(['may_prompt', 'unsupported', 'settings_only'])('leaves test disabled with %s permission', async state => {
  ui.permission.mockResolvedValue(state);
  usePushSettings();
  await Promise.resolve();
  expect(usePushSettings().canTest).toBe(false);
  await usePushSettings().test();
  expect(ui.sendTest).not.toHaveBeenCalled();
  expect(ui.request).not.toHaveBeenCalled();
});

it.each([{ phone: 'guest' }, { isSignedIn: false }, { hydrated: false }])('prevents an anonymous or unready session from testing', async patch => {
  Object.assign(ui.session, patch);
  ui.permission.mockResolvedValue('register');
  usePushSettings();
  await Promise.resolve();
  expect(usePushSettings().canTest).toBe(false);
  await usePushSettings().test();
  expect(ui.sendTest).not.toHaveBeenCalled();
});

it('restores the device settings link if access changed after the button appeared', async () => {
  ui.permission.mockResolvedValue('register');
  ui.sendTest.mockResolvedValue('settings_only');
  usePushSettings();
  await Promise.resolve();
  await usePushSettings().test();
  expect(usePushSettings()).toMatchObject({ notice: 'blocked', canTest: false, testResult: null });
  expect(ui.request).not.toHaveBeenCalled();
});

it.each(['unregistered', 'unavailable', 'rate_limited'])('shows %s without reporting a successful test', async status => {
  ui.permission.mockResolvedValue('register');
  ui.sendTest.mockResolvedValue(status);
  usePushSettings();
  await Promise.resolve();
  await usePushSettings().test();
  expect(usePushSettings()).toMatchObject({ testResult: status, coolingDown: status === 'rate_limited', busy: false });
});

it('discards a response when the signed-in customer changes', async () => {
  ui.permission.mockResolvedValue('register');
  usePushSettings();
  await Promise.resolve();
  const pending = usePushSettings().test();
  ui.session.favoriteIdentityVersion++;
  await pending;
  expect(usePushSettings().testResult).toBeNull();
});
