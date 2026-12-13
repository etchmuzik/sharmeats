/**
 * Expo push notification registration.
 *
 * The backend half already exists: push_tokens table (014) + expo-push edge
 * function fan out order events to whatever tokens are registered. This module
 * is the missing client half — ask permission, fetch the Expo token, hand it
 * to the data layer.
 *
 * Notes:
 *  - Only meaningful in live mode on a real device with a dev/production build
 *    (remote push does not work in Expo Go or simulators).
 *  - Registration is idempotent; we call it after auth on every cold start.
 *  - On sign-out call unregisterPush() so the next user on this device does
 *    not receive the previous account's order updates.
 */
import type { NotificationTestResult } from '@sharmeats/notification-taps';
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { useNavigationContainerRef, useRouter } from 'expo-router';
import { expoTapSource, listenForNotificationTaps } from './notificationTaps';
import { db, isBackendLive } from '../data';
import { captureError, track } from './analytics';
import {
  decidePermissionAction,
  permissionAnalytics,
  type PermissionDecision,
  type PermissionState,
  type PrimerContext,
} from './pushPermission';
import { routeForNotification, routeDestination } from './notificationRoute';
import { foregroundNotice } from './foregroundNotice';
import { openAttributionWindow } from './notificationAttribution';
import { revokePushIdentity } from './pushTokenLifecycle';

let lastToken: string | null = null;
const PUSH_TOKEN_STORAGE_KEY = '@sharmeats/customer/push-token';

function easProjectId(): string | undefined {
  const fromExtra = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)
    ?.eas?.projectId;
  const fromEas = (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig
    ?.projectId;
  return fromExtra ?? fromEas;
}

export function configureNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async notification => foregroundNotice(notification.request.content.data?.event),
  });
}

/** Read the current OS permission state, or null if it cannot be read. */
async function readPermission(): Promise<PermissionState | null> {
  try {
    const p = await Notifications.getPermissionsAsync();
    return {
      status: p.status as PermissionState['status'],
      ios: (p as { ios?: { status?: number } }).ios ?? null,
      canAskAgain: p.canAskAgain,
    };
  } catch {
    return null;
  }
}

/** What the app should do about push permission right now. */
export async function getPermissionDecision(): Promise<PermissionDecision> {
  if (Constants.executionEnvironment === 'storeClient') return 'unsupported';
  return decidePermissionAction(await readPermission(), {
    isDevice: Device.isDevice,
    platform: Platform.OS,
  });
}

/** Android needs an explicit channel or HIGH-importance pushes are silent. */
async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('default', {
    name: 'Order updates',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
  });
}

/**
 * Obtain and store the Expo token. Assumes permission is already granted —
 * callers decide that via getPermissionDecision().
 */
async function registerToken(test?: { current: () => boolean }): Promise<string | null> {
  await ensureAndroidChannel();
  const projectId = easProjectId();
  if (!projectId) throw new Error('Missing Expo project for push registration');
  const { data: token } = await Notifications.getExpoPushTokenAsync(
    { projectId },
  );
  if (!token) throw new Error('Missing device push token');
  // A deliberate test also repairs registrations that disappeared server-side.
  if (!test && token === lastToken) return token;
  if (test && !test.current()) return null;
  await db.user.registerPushToken(token, Platform.OS as 'ios' | 'android', projectId);
  if (test && !test.current()) return null;
  lastToken = token;
  await AsyncStorage.setItem(PUSH_TOKEN_STORAGE_KEY, token).catch((storageError) => {
    captureError(storageError, { where: 'registerForPush.persistToken' });
  });
  return token;
}

/** Called only by the settings button. Recheck permission without prompting,
 * and obtain this installation's current token instead of using stored data. */
export async function testPushOnDevice(current: () => boolean): Promise<
  NotificationTestResult | Exclude<PermissionDecision, 'register'>
> {
  if (!isBackendLive || !current()) return 'unsupported';
  const permission = await getPermissionDecision();
  if (permission !== 'register') return permission;
  let token: string | null;
  try {
    token = await registerToken({ current });
  } catch {
    return 'unregistered';
  }
  if (!token || !current()) return 'unavailable';
  return db.user.requestNotificationTest(token);
}

/**
 * Startup path: register a token IF permission already exists. NEVER prompts.
 *
 * This used to call requestPermissionsAsync(), so a brand-new customer met the
 * OS dialog before seeing a single restaurant, with nothing explaining what it
 * was for. iOS shows that dialog exactly once, so a reflexive "Don't Allow"
 * was unrecoverable in-app — the easiest possible way to lose the permission
 * permanently.
 *
 * Splitting it also fixes a real bug: someone who denied and later enabled
 * notifications in iOS Settings never got a token, because the only path to
 * registration ran through a request the OS silently refused to show. Now every
 * launch re-checks and registers.
 */
export async function registerForPush(): Promise<void> {
  if (!isBackendLive) return;
  try {
    const permission = await getPermissionDecision();
    if (permission === 'settings_only') await unregisterPush();
    if (permission !== 'register') return;
    await registerToken();
  } catch (e) {
    // Push is best-effort — never block app start on it.
    captureError(e, { where: 'registerForPush' });
  }
}

/**
 * Ask the OS, having already shown our own primer.
 *
 * Only call this after the customer has agreed to the primer at a value moment
 * (see PrimerContext). Returns whether permission was granted so the caller can
 * update its UI without re-reading the OS.
 */
export async function requestPushPermission(context: PrimerContext): Promise<boolean> {
  if (!isBackendLive) return false;
  try {
    const decision = await getPermissionDecision();
    if (decision === 'register') {
      await registerToken();
      return true;
    }
    if (decision !== 'may_prompt') return false;

    const { status } = await Notifications.requestPermissionsAsync();
    const granted = status === 'granted';
    // Bounded properties only — never the token (Package 01 §4).
    track('push_permission', permissionAnalytics(context, granted ? 'granted' : 'denied'));
    if (granted) await registerToken();
    return granted;
  } catch (e) {
    captureError(e, { where: 'requestPushPermission' });
    return false;
  }
}

/** Message ids are uuids we minted; anything else is not ours. */
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Record one accepted notification open for the customer funnel.
 *
 * A notification payload is UNTRUSTED input: it arrives from the network and is
 * not signed. So nothing is forwarded verbatim. `event` is length-capped and
 * character-restricted (an unbounded string becomes an unbounded PostHog
 * property), and the route is reduced to its first path segment — `/order/<id>`
 * becomes `order`, which is what funnel analysis needs and carries no order id.
 * The deny-list in track() is the backstop, not the only defence.
 */
function trackNotificationOpen(data: Record<string, unknown> | undefined, route: string): void {
  const rawEvent = typeof data?.event === 'string' ? data.event : '';
  const event = /^[a-z0-9_]{1,40}$/.test(rawEvent) ? rawEvent : 'unknown';
  const destination = routeDestination(route);
  const campaignId = typeof data?.campaignId === 'string' ? data.campaignId : undefined;
  const messageId = typeof data?.messageId === 'string' ? data.messageId : undefined;
  const validCampaign = campaignId && /^[a-zA-Z0-9-]{1,64}$/.test(campaignId) ? campaignId : undefined;
  const validMessage = messageId && UUID_RE.test(messageId) ? messageId : undefined;

  track('notification_opened', {
    notification_event: event,
    destination,
    ...(validCampaign ? { campaign_id: validCampaign } : {}),
    // The message id is a uuid we minted (mig 171) — not free text — so it is safe
    // as an analytics property and is what joins a tap to its push server-side.
    ...(validMessage ? { message_id: validMessage } : {}),
  });

  // [P03-F] Open the attribution window for subsequent funnel events. Bounded, so
  // an order placed a week after a tap is not credited to that notification.
  if (validMessage) openAttributionWindow(validMessage, validCampaign);

  // [P03-F] Tell the server, so open rate is measurable from the push side rather
  // than only from the analytics provider. Fire-and-forget by design: the repo
  // swallows every failure, because attribution is worth strictly less than the
  // customer reaching the screen they tapped.
  if (isBackendLive && validMessage) {
    void db.user.recordNotificationOpen(validMessage);
  }
}

// The OS retains a launch tap while persisted session settings and the navigator hydrate.
export function useNotificationRouting(hydrated: boolean): void {
  const router = useRouter();
  const navigation = useNavigationContainerRef();
  const handled = useRef(new Set<string>());
  useEffect(() => {
    if (Platform.OS === 'web' || !hydrated) return;
    return listenForNotificationTaps(expoTapSource(navigation, AppState, Notifications), handled.current, data => {
      const route = routeForNotification(data);
      if (!route) return;
      router.navigate(route);
      // navigate returns synchronously. Count the tap only after it was accepted.
      try { trackNotificationOpen(data, route); }
      catch (error) { captureError(error, { where: 'customer.notificationOpenAnalytics' }); }
    }, error => captureError(error, { where: 'customer.notificationTap' }));
  }, [hydrated, navigation, router]);
}

/** Revoke this device's push identity, including after a cold process restart. */
export async function unregisterPush(): Promise<boolean> {
  const inMemoryToken = lastToken;
  // Drop the in-memory dedupe guard BEFORE revocation, unconditionally. If the
  // revocation fails (offline, RLS error) the persisted key is kept so a later
  // attempt still finds the token — but registerToken() must never skip the
  // register_push_token transfer for the NEXT account because the token
  // "looks the same": that leaves the device mapped to the departing user.
  lastToken = null;
  return revokePushIdentity({
    inMemoryToken,
    readStoredToken: () => AsyncStorage.getItem(PUSH_TOKEN_STORAGE_KEY),
    deleteServerToken: async (token) => {
      // No server mapping exists in mock mode, so there is nothing to revoke.
      if (!isBackendLive) return true;
      try {
        await db.user.unregisterPushToken(token);
        return true;
      } catch (error) {
        captureError(error, { where: 'unregisterPush.delete' });
        return false;
      }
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
