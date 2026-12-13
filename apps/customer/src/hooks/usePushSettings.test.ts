import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePushSettings } from './usePushSettings';

const ui = vi.hoisted(() => ({
  permission: vi.fn(), request: vi.fn(),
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
  useRef: (initial: unknown) => initial === false ? ui.requesting : ui.version,
  useState: (initial: unknown) => initial === null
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
vi.mock('../lib/push', () => ({ getPermissionDecision: ui.permission, requestPushPermission: ui.request }));

beforeEach(() => {
  ui.notice = null;
  ui.busy = false;
  ui.permission.mockReset().mockResolvedValue('may_prompt');
  ui.request.mockReset();
  ui.requesting.current = false;
  ui.version.current = 0;
});
afterEach(() => {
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
