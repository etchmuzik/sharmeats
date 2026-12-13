import { beforeEach, expect, it, vi } from 'vitest';
import { registerForPush, testPushOnDevice } from './push';

const device = vi.hoisted(() => ({
  permission: vi.fn(), prompt: vi.fn(), token: vi.fn(), register: vi.fn(), requestTest: vi.fn(),
  constants: { executionEnvironment: 'standalone', easConfig: { projectId: 'customer-project' } },
}));
vi.mock('expo-notifications', () => ({
  getPermissionsAsync: device.permission, requestPermissionsAsync: device.prompt, getExpoPushTokenAsync: device.token,
}));
vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-constants', () => ({ default: device.constants }));
vi.mock('expo-router', () => ({}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { setItem: vi.fn(async () => {}) } }));
vi.mock('./analytics', () => ({ captureError: vi.fn(), track: vi.fn() }));
vi.mock('../data', () => ({
  isBackendLive: true,
  db: { user: { registerPushToken: device.register, requestNotificationTest: device.requestTest } },
}));

const current = () => true;
const token = 'ExpoPushToken[this-phone]';

beforeEach(() => {
  vi.clearAllMocks();
  device.constants.executionEnvironment = 'standalone';
  device.permission.mockResolvedValue({ status: 'granted' });
  device.token.mockResolvedValue({ data: token });
  device.register.mockResolvedValue(undefined);
  device.requestTest.mockResolvedValue('queued');
});

it('refreshes the device registration even after launch and targets only the freshly fetched token', async () => {
  device.token.mockResolvedValueOnce({ data: 'ExpoPushToken[old]' });
  await registerForPush();
  expect(device.requestTest).not.toHaveBeenCalled();
  expect(await testPushOnDevice(current)).toBe('queued');
  expect(device.token).toHaveBeenLastCalledWith({ projectId: 'customer-project' });
  expect(device.register).toHaveBeenLastCalledWith(token, 'ios', 'customer-project');
  expect(device.requestTest).toHaveBeenCalledExactlyOnceWith(token);
  expect(device.prompt).not.toHaveBeenCalled();

  device.register.mockRejectedValueOnce(Error('registration failed'));
  expect(await testPushOnDevice(current)).toBe('unregistered');
  expect(device.requestTest).toHaveBeenCalledOnce();
});

it.each([['denied', 'settings_only'], ['undetermined', 'may_prompt']])(
  'checks %s permission without triggering a prompt, registration or test', async (status, expected) => {
    device.permission.mockResolvedValue({ status });
    expect(await testPushOnDevice(current)).toBe(expected);
    expect(device.prompt).not.toHaveBeenCalled();
    expect(device.token).not.toHaveBeenCalled();
    expect(device.requestTest).not.toHaveBeenCalled();
  },
);

it('fails safely when a device token cannot be obtained', async () => {
  device.token.mockRejectedValueOnce(Error('offline'));
  expect(await testPushOnDevice(current)).toBe('unregistered');
  expect(device.register).not.toHaveBeenCalled();
  expect(device.requestTest).not.toHaveBeenCalled();
});

it('does not register or send if the user changed during token lookup', async () => {
  let active = true;
  device.token.mockImplementationOnce(async () => { active = false; return { data: token }; });
  expect(await testPushOnDevice(() => active)).toBe('unavailable');
  expect(device.register).not.toHaveBeenCalled();
  expect(device.requestTest).not.toHaveBeenCalled();
});

it('does not offer remote notification tests in Expo Go', async () => {
  device.constants.executionEnvironment = 'storeClient';
  expect(await testPushOnDevice(current)).toBe('unsupported');
  expect(device.permission).not.toHaveBeenCalled();
  expect(device.requestTest).not.toHaveBeenCalled();
});

it('never retries an ambiguous diagnostic or reports an unexpected RPC response as queued', async () => {
  const { requestNotificationTest } = await import('@sharmeats/notification-taps');
  const rpc = vi.fn()
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ data: 'queued', error: { code: 'failure' } })
    .mockResolvedValueOnce({ data: 'sent', error: null })
    .mockResolvedValueOnce({ data: 'rate_limited', error: null });
  expect(await requestNotificationTest('customer', 'invalid', rpc)).toBe('unregistered');
  expect(rpc).not.toHaveBeenCalled();
  expect(await requestNotificationTest('customer', token, rpc)).toBe('unavailable');
  expect(rpc).toHaveBeenCalledExactlyOnceWith({ p_app_surface: 'customer', p_token: token });
  expect(await requestNotificationTest('customer', token, rpc)).toBe('unavailable');
  expect(await requestNotificationTest('customer', token, rpc)).toBe('unavailable');
  expect(await requestNotificationTest('customer', token, rpc)).toBe('rate_limited');
});
