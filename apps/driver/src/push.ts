/**
 * Expo push notification registration (driver app).
 *
 * The backend half already exists: auto_assign_order() pushes a `new_offer`
 * event to the driver's profile via the expo-push edge function, which looks up
 * tokens in public.push_tokens by user_id. This module is the missing client
 * half — ask permission, fetch the Expo token, store it against the driver's
 * auth user (which equals drivers.profile_id, so the offer push resolves).
 *
 * Notes:
 *  - Remote push only works on a real device with a dev/production build (not
 *    Expo Go or simulators).
 *  - Registration is idempotent; call it after sign-in on every cold start.
 *  - On sign-out call unregisterPush() so the next driver on this device does
 *    not receive the previous account's offers.
 */
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { getSupabase, isSupabaseConfigured } from './supabase';
import { isReviewAccount } from './driverAccess';
import { captureError } from './lib/crash';
import { revokePushIdentity } from './pushTokenLifecycle';
import { requestNotificationTest, type NotificationTestResult } from '@sharmeats/notification-taps';

let lastToken: string | null = null;
let lastOwner: string | null = null;
const PUSH_TOKEN_STORAGE_KEY = '@sharmeats/driver/push-token';

function easProjectId(): string | undefined {
  const fromExtra = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)
    ?.eas?.projectId;
  const fromEas = (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig
    ?.projectId;
  return fromExtra ?? fromEas;
}

/** Foreground presentation: show a banner for a new offer while the app is open. */
export function configureNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const payload = notification.request.content.data;
      let present = true;
      if (payload?.event === 'new_offer') {
        present = false;
        if (typeof payload.assignmentId === 'string' && isSupabaseConfigured()) {
          try {
            const { data } = await getSupabase().from('order_assignments').select('id')
              .eq('id', payload.assignmentId).eq('status', 'offered')
              .gt('offer_expires_at', new Date().toISOString()).maybeSingle();
            present = Boolean(data);
          } catch {
            // The live in-app list will resync on reconnect.
          }
        }
      }
      return {
        shouldShowAlert: present, shouldShowBanner: present, shouldShowList: present,
        shouldPlaySound: present, shouldSetBadge: false,
      };
    },
  });
}

export type OfferAlertStatus = 'registered' | 'disabled' | 'unavailable';
let registration: Promise<OfferAlertStatus> | null = null;

export async function registerForPush(requestPermission = true): Promise<boolean> {
  return await registerOfferAlerts(requestPermission) === 'registered';
}

export function registerOfferAlerts(requestPermission = true): Promise<OfferAlertStatus> {
  // A system permission dialog can foreground the app before registration
  // completes. The resume handler must observe the same permission/token result.
  registration ??= registerDevice(requestPermission).finally(() => { registration = null; });
  return registration;
}

async function registerDevice(requestPermission: boolean): Promise<OfferAlertStatus> {
  if (!isSupabaseConfigured() || Platform.OS === 'web' || !Device.isDevice) return 'unavailable';
  try {
    let registered: OfferAlertStatus = 'registered';
    if (Platform.OS === 'android') {
      // High-importance channel so a new delivery offer surfaces with sound —
      // a driver must not miss an offer (they expire in ~45s).
      const channel = await Notifications.setNotificationChannelAsync('offers', {
        name: 'Delivery offers',
        importance: Notifications.AndroidImportance.MAX,
        vibrationPattern: [0, 250, 250, 250],
        sound: 'default',
      });
      // A rider may turn off just the offers channel. Keep the device bound
      // for chat and other channels while offering a settings shortcut.
      if (channel?.importance === Notifications.AndroidImportance.NONE) registered = 'disabled';
    }

    let { status, canAskAgain } = await Notifications.getPermissionsAsync();
    if (requestPermission && status === 'undetermined' && canAskAgain) {
      ({ status } = await Notifications.requestPermissionsAsync());
    }
    if (status !== 'granted') {
      // Users can revoke permission in system settings after registration.
      // Remove the stale device binding so dispatch can surface the fallback.
      await unregisterPush();
      return 'disabled';
    }

    const projectId = easProjectId();
    if (!projectId) throw new Error('Missing Expo project for push registration');
    const { data: token } = await Notifications.getExpoPushTokenAsync(
      { projectId },
    );
    if (!token) return 'unavailable';

    const sb = getSupabase();
    const {
      data: { user },
    } = await sb.auth.getUser();
    // A pending OS permission prompt can outlive the previous account.
    if (!user || isReviewAccount(user)) return 'unavailable';
    // A shared phone can change accounts without changing Expo tokens.
    if (token === lastToken && lastOwner === user.id) return registered;
    // The RPC transfers this physical device token away from any prior account.
    // A direct (user_id, token) upsert leaves the same token on both accounts.
    const { error } = await sb.rpc('register_app_push_token', {
      p_app_surface: 'driver',
      p_project_id: projectId,
      p_token: token,
      p_platform: Platform.OS as 'ios' | 'android',
    });
    if (error) {
      // The in-app offer feed remains available when registration fails.
      captureError(error, { where: 'driver.registerForPush.rpc', code: error.code });
      return 'unavailable';
    }
    lastToken = token;
    lastOwner = user.id;
    await AsyncStorage.setItem(PUSH_TOKEN_STORAGE_KEY, token).catch((storageError) => {
      captureError(storageError, { where: 'driver.registerForPush.persistToken' });
    });
    return registered;
  } catch (error) {
    captureError(error, { where: 'driver.registerForPush' });
    return 'unavailable';
  }
}

type AlertTest = { status: OfferAlertStatus; result: NotificationTestResult };
let pendingTest: { profileId: string; task: Promise<AlertTest> } | null = null;

/** Only a deliberate tap may request a test. Re-read permissions and the
 * current installation's Expo token, even if registration was cached. */
export function testOfferAlerts(profileId: string): Promise<AlertTest> {
  if (pendingTest?.profileId === profileId) return pendingTest.task;
  const task = testCurrentInstallation(profileId).finally(() => {
    if (pendingTest?.task === task) pendingTest = null;
  });
  pendingTest = { profileId, task };
  return task;
}

async function testCurrentInstallation(profileId: string): Promise<AlertTest> {
  if (!lastToken || lastOwner !== profileId) return { status: 'unavailable', result: 'unregistered' };
  const status = await registerOfferAlerts(false);
  if (status !== 'registered') return { status, result: 'unavailable' };
  const token = lastToken;
  if (!token || lastOwner !== profileId || pendingTest?.profileId !== profileId) return { status: 'unavailable', result: 'unregistered' };
  const result = await requestNotificationTest('driver', token,
    args => getSupabase().rpc('request_notification_test', args));
  if (result === 'unregistered') {
    // Let the existing recovery button restore a missing server mapping.
    if (lastToken === token && lastOwner === profileId) lastOwner = null;
    return { status: 'unavailable', result };
  }
  return { status, result };
}

/** Revoke this device's push identity, including after a cold process restart. */
export async function unregisterPush(): Promise<boolean> {
  pendingTest = null;
  const inMemoryToken = lastToken;
  // Drop the in-memory dedupe guard BEFORE revocation, unconditionally. If the
  // revocation fails the persisted key is kept for a later attempt, but
  // registerForPush() must never skip register_push_token for the NEXT driver
  // because the token "looks the same" — that leaves the device mapped to the
  // departing account.
  lastToken = null;
  lastOwner = null;
  return revokePushIdentity({
    inMemoryToken,
    readStoredToken: () => AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY),
    deleteServerToken: async (token) => {
      if (!isSupabaseConfigured()) return false;
      const { error } = await getSupabase().from('push_tokens').delete().eq('token', token);
      if (error) {
        captureError(error, { where: 'driver.unregisterPush.delete', code: error.code });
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
