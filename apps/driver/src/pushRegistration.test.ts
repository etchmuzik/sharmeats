import { afterEach, expect, it, vi } from 'vitest';
import manifest from '../app.json';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), setItem: vi.fn(), getToken: vi.fn(), platform: { OS: 'ios' }, setChannel: vi.fn() }));
vi.mock('react-native', () => ({ Platform: mocks.platform }));
vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-constants', async () => ({ default: { expoConfig: (await import('../app.json')).default.expo } }));
vi.mock('expo-notifications', () => ({
  getPermissionsAsync: async () => ({ status: 'granted' }),
  getExpoPushTokenAsync: mocks.getToken,
  setNotificationChannelAsync: mocks.setChannel,
  AndroidImportance: { MAX: 7, NONE: 2 },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { setItem: mocks.setItem } }));
vi.mock('./supabase', () => ({ isSupabaseConfigured: () => true, getSupabase: () => ({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } }) }));
vi.mock('./lib/crash', () => ({ captureError: vi.fn() }));
import { registerForPush, registerOfferAlerts, testOfferAlerts } from './push';

afterEach(() => {
  mocks.platform.OS = 'ios';
  vi.clearAllMocks();
});

it('registers a signed-in driver installation with the Expo project used for its token, retrying an unconfirmed registration', async () => {
  const token = 'ExpoPushToken[test-installation]';
  const projectId = manifest.expo.extra.eas.projectId;
  mocks.getToken.mockResolvedValue({ data: token });
  mocks.getUser.mockResolvedValueOnce({data: {user: null}}).mockResolvedValue({data: {user: {id: 'staff-profile'}}});
  mocks.rpc.mockResolvedValueOnce({error: {code: 'NETWORK'}}).mockResolvedValue({error: null});
  mocks.setItem.mockResolvedValue(undefined);
  await registerForPush();
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(await registerOfferAlerts(false)).toBe('unavailable');
  expect(mocks.setItem).not.toHaveBeenCalled();
  await registerForPush();
  expect(mocks.getToken).toHaveBeenCalledWith({ projectId });
  expect(mocks.rpc).toHaveBeenCalledWith('register_app_push_token', {
    p_token: token, p_platform: 'ios', p_app_surface: 'driver', p_project_id: projectId,
  });
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
  expect(mocks.setItem).toHaveBeenCalledOnce();
});


it('shows disabled Android offer alerts separately from a failed token registration and rechecks on resume', async () => {
  mocks.platform.OS = 'android';
  mocks.setChannel.mockResolvedValueOnce({ importance: 2 }).mockResolvedValueOnce({ importance: 7 });
  mocks.getToken.mockResolvedValue({ data: 'ExpoPushToken[android-installation]' });
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'driver-profile' } } });
  mocks.rpc.mockResolvedValue({ error: null });
  mocks.setItem.mockResolvedValue(undefined);

  expect(await registerOfferAlerts(false)).toBe('disabled');
  expect(await registerOfferAlerts(false)).toBe('registered');
  expect(mocks.setChannel).toHaveBeenCalledTimes(2);
  expect(mocks.rpc).toHaveBeenCalledOnce();
});

it('rebinds a shared phone when its driver changes even if the Expo token is identical', async () => {
  mocks.getToken.mockResolvedValue({ data: 'ExpoPushToken[shared]' });
  mocks.getUser
    .mockResolvedValueOnce({ data: { user: { id: 'first' } } })
    .mockResolvedValueOnce({ data: { user: null } })
    .mockResolvedValue({ data: { user: { id: 'second' } } });
  mocks.rpc.mockResolvedValue({ error: null });

  expect(await registerOfferAlerts(false)).toBe('registered');
  expect(await registerOfferAlerts(false)).toBe('unavailable');
  expect(await registerOfferAlerts(false)).toBe('registered');
  expect(await registerOfferAlerts(false)).toBe('registered');
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
});

it('sends a single explicit driver test to the fresh Expo token after a rotation', async () => {
  const profileId = 'rider';
  const fresh = 'ExpoPushToken[fresh-driver]';
  mocks.getUser.mockResolvedValue({ data: { user: { id: profileId } } });
  mocks.getToken.mockResolvedValueOnce({ data: 'ExpoPushToken[old-driver]' }).mockResolvedValue({ data: fresh });
  mocks.setItem.mockResolvedValue(undefined);
  mocks.rpc.mockResolvedValue({ error: null, data: 'queued' });
  expect(await registerOfferAlerts(false)).toBe('registered');
  expect(mocks.rpc).toHaveBeenCalledOnce();
  expect((await testOfferAlerts('another-user')).result).toBe('unregistered');
  const pending = testOfferAlerts(profileId);
  expect(testOfferAlerts(profileId)).toBe(pending);
  expect(await pending).toEqual({ status: 'registered', result: 'queued' });
  expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
    'register_app_push_token', 'register_app_push_token', 'request_notification_test',
  ]);
  expect(mocks.rpc).toHaveBeenLastCalledWith('request_notification_test', { p_app_surface: 'driver', p_token: fresh });
});

it('skips the driver test if the offers channel is now off or registration fails', async () => {
  const profileId = 'android-driver';
  mocks.platform.OS = 'android';
  mocks.setChannel.mockResolvedValueOnce({ importance: 7 }).mockResolvedValueOnce({ importance: 2 }).mockResolvedValue({ importance: 7 });
  mocks.getUser.mockResolvedValue({ data: { user: { id: profileId } } });
  mocks.getToken.mockResolvedValue({ data: 'ExpoPushToken[driver-check]' });
  mocks.setItem.mockResolvedValue(undefined);
  mocks.rpc.mockResolvedValue({ error: null });
  await registerOfferAlerts(false);
  expect((await testOfferAlerts(profileId)).status).toBe('disabled');
  mocks.getToken.mockResolvedValueOnce({ data: 'ExpoPushToken[driver-new]' });
  mocks.rpc.mockResolvedValueOnce({ error: { code: 'offline' } });
  expect((await testOfferAlerts(profileId)).result).toBe('unavailable');
  expect(mocks.rpc).not.toHaveBeenCalledWith('request_notification_test', expect.anything());
});

it('does not retry an ambiguous test, keeps rate limits and recovers a missing driver registration', async () => {
  const profileId = 'driver-retry';
  mocks.getToken.mockResolvedValue({ data: 'ExpoPushToken[driver-retry]' });
  mocks.getUser.mockResolvedValue({ data: { user: { id: profileId } } });
  mocks.setItem.mockResolvedValue(undefined);
  mocks.rpc.mockResolvedValue({ error: null });
  await registerOfferAlerts(false);
  mocks.rpc.mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValueOnce({ data: 'rate_limited', error: null })
    .mockResolvedValueOnce({ data: 'unregistered', error: null });
  expect(await testOfferAlerts(profileId)).toEqual({ status: 'registered', result: 'unavailable' });
  expect(await testOfferAlerts(profileId)).toEqual({ status: 'registered', result: 'rate_limited' });
  expect(await testOfferAlerts(profileId)).toEqual({ status: 'unavailable', result: 'unregistered' });
  expect(await registerOfferAlerts(false)).toBe('registered');
  expect(mocks.rpc.mock.calls.map(([name]) => name)).toEqual([
    'register_app_push_token', 'request_notification_test', 'request_notification_test',
    'request_notification_test', 'register_app_push_token',
  ]);
});

it('never binds a pending push registration to a newly signed-in reviewer', async () => {
  mocks.getToken.mockResolvedValue({ data: 'ExpoPushToken[old-device]' });
  mocks.getUser.mockResolvedValue({ data: { user: {
    id: 'review', app_metadata: { sharmeats_driver_demo: true },
  } } });
  expect(await registerOfferAlerts(false)).toBe('unavailable');
  expect(mocks.rpc).not.toHaveBeenCalled();
  expect(mocks.setItem).not.toHaveBeenCalled();
});
