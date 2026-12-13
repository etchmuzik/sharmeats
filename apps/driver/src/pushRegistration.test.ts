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
import { registerForPush, registerOfferAlerts } from './push';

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
