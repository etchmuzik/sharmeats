import { afterEach, expect, it, vi } from 'vitest';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { configureNotificationHandler, registerForPush, registerOfferAlerts } from './push';

const fake = vi.hoisted(() => {
  const currentOffer = vi.fn();
  const deleteToken = vi.fn().mockResolvedValue({ error: null });
  const db = {
    from: vi.fn((table: string) => table === 'order_assignments'
      ? { select: () => offerQuery } : { delete: () => ({ eq: deleteToken }) }),
  };
  const offerQuery = { eq: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(), maybeSingle: currentOffer };
  return { currentOffer, deleteToken, db };
});
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), removeItem: vi.fn() },
}));
vi.mock('expo-notifications', () => ({
  getPermissionsAsync: vi.fn(),
  requestPermissionsAsync: vi.fn(),
  getExpoPushTokenAsync: vi.fn(),
  unregisterForNotificationsAsync: vi.fn().mockResolvedValue(undefined),
  setNotificationHandler: vi.fn(),
}));
vi.mock('./lib/crash', () => ({ captureError: vi.fn() }));
vi.mock('./supabase', () => ({ isSupabaseConfigured: () => true, getSupabase: () => fake.db }));
afterEach(() => vi.clearAllMocks());

it('denied phone permission removes the old token and reports in-app fallback without re-prompting', async () => {
  vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue({
    status: 'denied', canAskAgain: false,
  } as Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>);
  vi.mocked(AsyncStorage.getItem).mockResolvedValue('ExponentPushToken[old-device]');
  const [registered, status] = await Promise.all([registerForPush(), registerOfferAlerts(false)]);
  expect(registered).toBe(false);
  expect(status).toBe('disabled');
  expect(Notifications.getPermissionsAsync).toHaveBeenCalledOnce();
  expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
  expect(fake.deleteToken).toHaveBeenCalledWith('token', 'ExponentPushToken[old-device]');
});

it('a foreground offer banner requires a current assignment', async () => {
  configureNotificationHandler();
  const handler = vi.mocked(Notifications.setNotificationHandler).mock.lastCall?.[0];
  const offer = { request: { content: { data: { event: 'new_offer', assignmentId: 'offer' } } } } as unknown as Notifications.Notification;
  fake.currentOffer.mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({ data: { id: 'offer' } });
  expect((await handler?.handleNotification(offer))?.shouldShowBanner).toBe(false);
  expect((await handler?.handleNotification(offer))?.shouldShowBanner).toBe(true);
});

it('presents a foreground test with sound without querying or creating an offer', async () => {
  configureNotificationHandler();
  const handler = vi.mocked(Notifications.setNotificationHandler).mock.lastCall?.[0];
  const test = { request: { content: { data: { event: 'notification_test' } } } } as unknown as Notifications.Notification;
  expect(await handler?.handleNotification(test)).toMatchObject({ shouldShowBanner: true, shouldPlaySound: true });
  expect(fake.db.from).not.toHaveBeenCalled();
});
