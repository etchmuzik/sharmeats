import * as Notifications from 'expo-notifications';
import { beforeEach, expect, it, vi } from 'vitest';
import manifest from '../app.json';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), getUser: vi.fn(), remove: vi.fn(), setItem: vi.fn(), getToken: vi.fn(), unregister: vi.fn(),
  permissions: vi.fn(), prompt: vi.fn(), channel: vi.fn(), intent: vi.fn(), settings: vi.fn(),
  platform: { OS: 'ios', Version: 35 }, device: { isDevice: true },
}));
vi.mock('react-native', () => ({ Platform: mocks.platform, Linking: { openSettings: mocks.settings, sendIntent: mocks.intent } }));
vi.mock('expo-device', () => mocks.device);
vi.mock('expo-constants', async () => ({ default: { expoConfig: (await import('../app.json')).default.expo } }));
vi.mock('expo-notifications', () => ({
  setNotificationHandler: vi.fn(),
  getPermissionsAsync: mocks.permissions, requestPermissionsAsync: mocks.prompt,
  getExpoPushTokenAsync: mocks.getToken, unregisterForNotificationsAsync: mocks.unregister,
  setNotificationChannelAsync: mocks.channel, AndroidImportance: { MAX: 7, DEFAULT: 5, NONE: 2 },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { setItem: mocks.setItem, getItem: async () => null, removeItem: async () => {} },
}));
vi.mock('./supabase', () => ({
  isSupabaseConfigured: () => true,
  getSupabase: () => ({
    rpc: mocks.rpc, auth: { getUser: mocks.getUser },
    from: () => ({ delete: () => ({ eq: mocks.remove }) }),
  }),
}));
vi.mock('./lib/crash', () => ({ captureError: vi.fn() }));
import { configureNotificationHandler, openOrderAlertSettings, registerForPush, testKitchenAlerts, unregisterPush } from './push';

const staff = 'staff-profile';
const token = 'ExpoPushToken[test-installation]';
beforeEach(async () => {
  await unregisterPush();
  vi.resetAllMocks();
  mocks.platform.OS = 'ios';
  mocks.device.isDevice = true;
  mocks.permissions.mockResolvedValue({ status: 'granted' });
  mocks.getUser.mockResolvedValue({ data: { user: { id: staff } } });
  mocks.getToken.mockResolvedValue({ data: token });
  mocks.rpc.mockResolvedValue({ error: null });
  mocks.remove.mockResolvedValue({ error: null });
  mocks.setItem.mockResolvedValue(undefined);
});

it('registers the signed-in restaurant project and retries an unconfirmed registration', async () => {
  const projectId = manifest.expo.extra.eas.projectId;
  mocks.getUser.mockResolvedValueOnce({ data: { user: null } });
  mocks.rpc.mockResolvedValueOnce({ error: { code: 'NETWORK' } });
  expect(await registerForPush(staff)).toBe('unavailable');
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(await registerForPush(staff)).toBe('unavailable');
  expect(mocks.setItem).not.toHaveBeenCalled();
  expect(await registerForPush(staff)).toBe('registered');
  expect(mocks.getToken).toHaveBeenCalledWith({ projectId });
  expect(mocks.rpc).toHaveBeenCalledWith('register_app_push_token', {
    p_token: token, p_platform: 'ios', p_app_surface: 'restaurant', p_project_id: projectId,
  });
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
  expect(mocks.setItem).toHaveBeenCalledOnce();
});

it('stays quiet on web and simulators', async () => {
  mocks.platform.OS = 'web';
  expect(await registerForPush(staff)).toBe('unsupported');
  mocks.platform.OS = 'ios';
  mocks.device.isDevice = false;
  expect(await registerForPush(staff)).toBe('unsupported');
  expect(mocks.permissions).not.toHaveBeenCalled();
});

it('does not prompt on resume and coalesces a permission dialog with the next resume', async () => {
  mocks.permissions.mockResolvedValue({ status: 'undetermined', canAskAgain: true });
  expect(await registerForPush(staff, false)).toBe('permission');
  expect(mocks.prompt).not.toHaveBeenCalled();
  mocks.prompt.mockResolvedValue({ status: 'granted' });
  const pending = registerForPush(staff);
  expect(registerForPush(staff, false)).toBe(pending);
  expect(await pending).toBe('registered');
  expect(mocks.prompt).toHaveBeenCalledOnce();
  expect(mocks.rpc).toHaveBeenCalledOnce();
});

it('revokes a denied device and rebinds after settings without prompting', async () => {
  await registerForPush(staff);
  mocks.permissions.mockResolvedValueOnce({ status: 'denied', canAskAgain: false });
  expect(await registerForPush(staff, false)).toBe('disabled');
  expect(mocks.remove).toHaveBeenCalledWith('token', token);
  expect(mocks.unregister).toHaveBeenCalledOnce();
  expect(await registerForPush(staff, false)).toBe('registered');
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
  expect(mocks.prompt).not.toHaveBeenCalled();
});

it('keeps other alerts registered while the order channel is blocked or silent', async () => {
  mocks.platform.OS = 'android';
  mocks.channel.mockResolvedValueOnce({ importance: 2 })
    .mockResolvedValueOnce({ importance: 4 }).mockResolvedValueOnce({ importance: 7, sound: null })
    .mockResolvedValue({ importance: 7, sound: 'default' });
  expect(await registerForPush(staff)).toBe('channel');
  expect(await registerForPush(staff, false)).toBe('quiet');
  expect(await registerForPush(staff, false)).toBe('quiet');
  expect(await registerForPush(staff, false)).toBe('registered');
  expect(mocks.channel).toHaveBeenCalledWith('orders', expect.objectContaining({ importance: 7, sound: 'default' }));
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect(mocks.unregister).not.toHaveBeenCalled();
});

it('directs staff to the orders channel, with fallback for vendor settings', async () => {
  mocks.platform.OS = 'android';
  await openOrderAlertSettings(true);
  expect(mocks.intent).toHaveBeenCalledWith('android.settings.CHANNEL_NOTIFICATION_SETTINGS', [
    { key: 'android.provider.extra.APP_PACKAGE', value: manifest.expo.android.package },
    { key: 'android.provider.extra.CHANNEL_ID', value: 'orders' },
  ]);
  mocks.intent.mockRejectedValueOnce(new Error('no matching activity'));
  await openOrderAlertSettings(false);
  expect(mocks.settings).toHaveBeenCalledOnce();
});

it('exposes iOS sound restrictions and Expo token failures', async () => {
  mocks.getToken.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: '' });
  expect(await registerForPush(staff)).toBe('unavailable');
  expect(await registerForPush(staff)).toBe('unavailable');
  mocks.permissions.mockResolvedValueOnce({ status: 'granted', ios: { allowsSound: false } });
  expect(await registerForPush(staff)).toBe('quiet');
  expect(await registerForPush(staff, false)).toBe('registered');
  expect(mocks.rpc).toHaveBeenCalledOnce();
});

it('transfers an identical token when staff change and refuses a mismatched session', async () => {
  expect(await registerForPush(staff)).toBe('registered');
  expect(await registerForPush('second')).toBe('unavailable');
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'second' } } });
  expect(await registerForPush('second')).toBe('registered');
  expect(await registerForPush('second', false)).toBe('registered');
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
});

it('drops stale token reads across sign-out without delaying the next staff member', async () => {
  let finish!: (result: { data: string }) => void;
  mocks.getToken.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const old = registerForPush(staff);
  await vi.waitFor(() => expect(mocks.getToken).toHaveBeenCalledOnce());
  await unregisterPush();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'second' } } });
  expect(await registerForPush('second')).toBe('registered');
  finish({ data: token });
  expect(await old).toBe('unsupported');
  expect(mocks.rpc).toHaveBeenCalledOnce();
});

it('waits for a pending write before revoking and retries transfer even if cleanup fails', async () => {
  let finish!: (result: { error: null }) => void;
  mocks.rpc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = registerForPush(staff);
  await vi.waitFor(() => expect(mocks.rpc).toHaveBeenCalledOnce());
  mocks.remove.mockResolvedValueOnce({ error: { code: 'NETWORK' } });
  mocks.unregister.mockRejectedValueOnce(new Error('offline'));
  const revoke = unregisterPush();
  expect(await registerForPush(staff, false)).toBe('unsupported');
  expect(mocks.remove).not.toHaveBeenCalled();
  finish({ error: null });
  await pending;
  expect(await revoke).toBe(false);
  expect(mocks.remove).toHaveBeenCalledWith('token', token);
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'second' } } });
  expect(await registerForPush('second')).toBe('registered');
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
});

it('only tests the current staff installation, re-reading the Expo token and coalescing double taps', async () => {
  await registerForPush(staff);
  expect(mocks.rpc).toHaveBeenCalledOnce();
  const fresh = 'ExponentPushToken[fresh-kitchen]';
  mocks.getToken.mockResolvedValue({ data: fresh });
  mocks.rpc.mockResolvedValue({ error: null, data: 'queued' });
  expect((await testKitchenAlerts('another-user')).result).toBe('unregistered');
  const pending = testKitchenAlerts(staff);
  expect(testKitchenAlerts(staff)).toBe(pending);
  expect(await pending).toEqual({ status: 'registered', result: 'queued' });
  expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
    'register_app_push_token', 'register_app_push_token', 'request_notification_test',
  ]);
  expect(mocks.rpc).toHaveBeenLastCalledWith('request_notification_test', { p_app_surface: 'restaurant', p_token: fresh });
});

it('stops when the order channel is silent, permission is revoked or staff have signed out', async () => {
  await registerForPush(staff);
  mocks.platform.OS = 'android';
  mocks.channel.mockResolvedValue({ importance: 7, sound: null });
  expect((await testKitchenAlerts(staff)).status).toBe('quiet');
  mocks.permissions.mockResolvedValue({ status: 'denied', canAskAgain: false });
  expect((await testKitchenAlerts(staff)).status).toBe('disabled');
  await unregisterPush();
  expect((await testKitchenAlerts(staff)).result).toBe('unregistered');
  expect(mocks.prompt).not.toHaveBeenCalled();
  expect(mocks.rpc).toHaveBeenCalledOnce();
});

it('keeps rate limits, avoids retrying an ambiguous test and restores a missing kitchen registration', async () => {
  await registerForPush(staff);
  mocks.rpc.mockResolvedValueOnce({ data: 'rate_limited', error: null })
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({ data: 'unregistered', error: null });
  expect(await testKitchenAlerts(staff)).toEqual({ status: 'registered', result: 'rate_limited' });
  expect(await testKitchenAlerts(staff)).toEqual({ status: 'registered', result: 'unavailable' });
  expect(await testKitchenAlerts(staff)).toEqual({ status: 'unavailable', result: 'unregistered' });
  expect(await registerForPush(staff, false)).toBe('registered');
  expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
    'register_app_push_token', 'request_notification_test', 'request_notification_test',
    'request_notification_test', 'register_app_push_token',
  ]);
});

it('presents a foreground test notification with sound independently of the kitchen bell', async () => {
  configureNotificationHandler();
  const handler = vi.mocked(Notifications.setNotificationHandler).mock.lastCall?.[0];
  const test = { request: { content: { data: { event: 'notification_test' } } } } as unknown as Notifications.Notification;
  expect(await handler?.handleNotification(test)).toMatchObject({ shouldShowBanner: true, shouldPlaySound: true });
  expect(mocks.rpc).not.toHaveBeenCalled();
});
