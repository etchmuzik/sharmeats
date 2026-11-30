import { expect, it, vi } from 'vitest';
import manifest from '../app.json';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), setItem: vi.fn(), getToken: vi.fn() }));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-constants', async () => ({ default: { expoConfig: (await import('../app.json')).default.expo } }));
vi.mock('expo-notifications', () => ({ getPermissionsAsync: async () => ({ status: 'granted' }), getExpoPushTokenAsync: mocks.getToken }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { setItem: mocks.setItem } }));
vi.mock('./supabase', () => ({ isSupabaseConfigured: () => true, getSupabase: () => ({ rpc: mocks.rpc, auth: { getUser: mocks.getUser } }) }));
vi.mock('./lib/crash', () => ({ captureError: vi.fn() }));
import { registerForPush } from './push';

it('registers a signed-in restaurant installation with the Expo project used for its token, retrying an unconfirmed registration', async () => {
  const token = 'ExpoPushToken[test-installation]';
  const projectId = manifest.expo.extra.eas.projectId;
  mocks.getToken.mockResolvedValue({ data: token });
  mocks.getUser.mockResolvedValueOnce({data: {user: null}}).mockResolvedValue({data: {user: {id: 'staff-profile'}}});
  mocks.rpc.mockResolvedValueOnce({error: {code: 'NETWORK'}}).mockResolvedValue({error: null});
  mocks.setItem.mockResolvedValue(undefined);
  await registerForPush();
  expect(mocks.rpc).not.toHaveBeenCalled();
  await registerForPush();
  expect(mocks.setItem).not.toHaveBeenCalled();
  await registerForPush();
  expect(mocks.getToken).toHaveBeenCalledWith({ projectId });
  expect(mocks.rpc).toHaveBeenCalledWith('register_app_push_token', {
    p_token: token, p_platform: 'ios', p_app_surface: 'restaurant', p_project_id: projectId,
  });
  expect(mocks.rpc).toHaveBeenCalledTimes(2);
  expect(mocks.setItem).toHaveBeenCalledOnce();
});
