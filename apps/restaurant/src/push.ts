/**
 * Expo push notification registration (restaurant app).
 *
 * A new order should BUZZ the kitchen tablet even when the app is backgrounded.
 * The backend pushes an `order_placed_merchant` event to the restaurant's
 * merchant_staff (mig 040); this module registers the tablet's Expo token
 * against the staffer's auth user so that push resolves.
 *
 * Notes:
 *  - Remote push only works on a real device with a dev/production build.
 *  - Registration is idempotent; call it after sign-in on every cold start.
 *  - On sign-out call unregisterPush() so the next staffer on this device does
 *    not receive the previous account's orders.
 */
import { Linking, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { getSupabase, isSupabaseConfigured } from './supabase';
import { captureError } from './lib/crash';
import { revokePushIdentity } from './pushTokenLifecycle';
import { requestNotificationTest, type NotificationTestResult } from '@sharmeats/notification-taps';

let binding: { staffId: string; token: string } | null = null;
const PUSH_TOKEN_STORAGE_KEY = '@sharmeats/restaurant/push-token';

function easProjectId(): string | undefined {
  const fromExtra = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)
    ?.eas?.projectId;
  const fromEas = (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig
    ?.projectId;
  return fromExtra ?? fromEas;
}

/** Foreground presentation: banner + sound for a new order while the app is open. */
export function configureNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

export type KitchenAlertStatus = 'unsupported' | 'registered' | 'permission' | 'disabled' | 'channel' | 'quiet' | 'unavailable';
let revocation: Promise<boolean> | null = null;
let registration: { staffId: string; result: Promise<KitchenAlertStatus> } | null = null;

// Serialize only writes. Sign-out can discard a pending permission dialog or
// token fetch immediately, but must revoke after any RPC already in flight.
let pendingWrite = Promise.resolve();
function writeIdentity<T>(write: () => Promise<T>): Promise<T> {
  const result = pendingWrite.then(write);
  pendingWrite = result.then(() => {}, () => {});
  return result;
}

export function registerForPush(staffId: string, requestPermission = true): Promise<KitchenAlertStatus> {
  if (!staffId || revocation || !isSupabaseConfigured() || Platform.OS === 'web' || !Device.isDevice) {
    return Promise.resolve('unsupported');
  }
  if (registration?.staffId === staffId) return registration.result;
  const current = () => registration?.result === result;
  const result: Promise<KitchenAlertStatus> = registerDevice(staffId, requestPermission, current)
    .finally(() => { if (current()) registration = null; });
  registration = { staffId, result };
  return result;
}

async function registerDevice(
  staffId: string, requestPermission: boolean, current: () => boolean,
): Promise<KitchenAlertStatus> {
  try {
    let status: KitchenAlertStatus = 'registered';
    if (Platform.OS === 'android') {
      // Expo returns the OS channel, including any overrides made by staff.
      const channel = await Notifications.setNotificationChannelAsync('orders', {
        name: 'New orders',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 300, 200, 300],
        sound: 'default',
      });
      if (!channel && Platform.Version >= 26) throw new Error('Missing order notification channel');
      if (channel?.importance === Notifications.AndroidImportance.NONE) status = 'channel';
      else if (channel && (channel.importance < Notifications.AndroidImportance.DEFAULT || channel.sound === null)) status = 'quiet';
    }

    let permission = await Notifications.getPermissionsAsync();
    if (!current()) return 'unsupported';
    if (requestPermission && permission.status === 'undetermined' && permission.canAskAgain) {
      permission = await Notifications.requestPermissionsAsync();
      if (!current()) return 'unsupported';
    }
    if (permission.status !== 'granted') {
      if (permission.status === 'undetermined' && permission.canAskAgain) return 'permission';
      await writeIdentity(async () => { if (current()) await revokeDevice(); });
      return 'disabled';
    }
    // Keep the token for other channels when only order alerts have been muted.
    if (permission.ios?.allowsSound === false || permission.ios?.allowsAlert === false) status = 'quiet';
    const projectId = easProjectId();
    if (!projectId) throw new Error('Missing Expo project for push registration');
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (!current()) return 'unsupported';
    if (!token) return 'unavailable';
    const sb = getSupabase();
    const { data: { user } } = await sb.auth.getUser();
    if (user?.id !== staffId) return 'unavailable';
    return await writeIdentity(async () => {
      if (!current()) return 'unsupported';
      if (binding?.staffId === staffId && binding.token === token) return status;
      // The scoped RPC transfers this installation away from any previous staffer.
      const { error } = await sb.rpc('register_app_push_token', {
        p_app_surface: 'restaurant',
        p_project_id: projectId,
        p_token: token,
        p_platform: Platform.OS as 'ios' | 'android',
      });
      if (error) {
        captureError(error, { where: 'restaurant.registerForPush.rpc', code: error.code });
        return 'unavailable';
      }
      binding = { staffId, token };
      await AsyncStorage.setItem(PUSH_TOKEN_STORAGE_KEY, token).catch((storageError) => {
        captureError(storageError, { where: 'restaurant.registerForPush.persistToken' });
      });
      return status;
    });
  } catch (error) {
    captureError(error, { where: 'restaurant.registerForPush' });
    return 'unavailable';
  }
}

type AlertTest = { status: KitchenAlertStatus; result: NotificationTestResult };
let pendingTest: { staffId: string; task: Promise<AlertTest> } | null = null;

/** Only a deliberate tap may request a test. Re-read permissions and the
 * current installation's Expo token, even if registration was cached. */
export function testKitchenAlerts(staffId: string): Promise<AlertTest> {
  if (pendingTest?.staffId === staffId) return pendingTest.task;
  const task = testCurrentInstallation(staffId).finally(() => {
    if (pendingTest?.task === task) pendingTest = null;
  });
  pendingTest = { staffId, task };
  return task;
}

async function testCurrentInstallation(staffId: string): Promise<AlertTest> {
  if (revocation || binding?.staffId !== staffId) return { status: 'unavailable', result: 'unregistered' };
  const status = await registerForPush(staffId, false);
  if (status !== 'registered') return { status, result: 'unavailable' };
  if (revocation || binding?.staffId !== staffId) return { status: 'unavailable', result: 'unregistered' };
  const { token } = binding;
  const result = await requestNotificationTest('restaurant', token,
    args => getSupabase().rpc('request_notification_test', args));
  if (result === 'unregistered') {
    // Let the existing recovery button restore a missing server mapping.
    if (binding?.token === token && binding.staffId === staffId) binding = null;
    return { status: 'unavailable', result };
  }
  return { status, result };
}

export async function openOrderAlertSettings(channel: boolean): Promise<void> {
  const packageName = Constants.expoConfig?.android?.package;
  if (Platform.OS === 'android' && Platform.Version >= 26 && packageName) {
    const extras = [{ key: 'android.provider.extra.APP_PACKAGE', value: packageName }];
    if (channel) extras.push({ key: 'android.provider.extra.CHANNEL_ID', value: 'orders' });
    try {
      await Linking.sendIntent(channel ? 'android.settings.CHANNEL_NOTIFICATION_SETTINGS' : 'android.settings.APP_NOTIFICATION_SETTINGS', extras);
      return;
    } catch {
      // Some tablet vendors expose notification controls only through app settings.
    }
  }
  await Linking.openSettings();
}

/** Revoke this tablet's push identity, including after a cold process restart. */
export function unregisterPush(): Promise<boolean> {
  registration = null;
  revocation ??= writeIdentity(revokeDevice).finally(() => { revocation = null; });
  return revocation;
}

async function revokeDevice(): Promise<boolean> {
  const inMemoryToken = binding?.token ?? null;
  binding = null;
  return revokePushIdentity({
    inMemoryToken,
    readStoredToken: () => AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY),
    deleteServerToken: async (token) => {
      if (!isSupabaseConfigured()) return false;
      const { error } = await getSupabase().from('push_tokens').delete().eq('token', token);
      if (error) {
        captureError(error, { where: 'restaurant.unregisterPush.delete', code: error.code });
        return false;
      }
      return true;
    },
    unregisterNative: async () => {
      if (Platform.OS === 'web') return true;
      await Notifications.unregisterForNotificationsAsync();
      return true;
    },
    clearStoredToken: async () => {
      await AsyncStorage.removeItem(PUSH_TOKEN_STORAGE_KEY);
    },
  });
}
