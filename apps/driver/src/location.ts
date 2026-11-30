/**
 * Driver location and presence.
 *
 * Active deliveries use a high-frequency OS location task and publish both a
 * private Realtime dot and an authoritative driver_ping. Online drivers between
 * jobs use the same OS task at low frequency, so a suspended JavaScript timer
 * cannot silently age them out of the dispatch pool.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import { Platform } from 'react-native';
import { startForegroundLocationTask } from './foregroundLocationTask';
import {
  ACTIVE_ORDER_STORAGE_KEY,
  DRIVER_LOCATION_TASK,
  DRIVER_ONLINE_STORAGE_KEY,
} from './backgroundLocationTask';
import {
  DRIVER_LOCALE_STORAGE_KEY,
  presenceNotificationCopy,
  trackingNotificationCopy,
} from './i18n';
import { fixIsRecent } from './locationCore';
import { getSupabase } from './supabase';

const ACTIVE_DISTANCE_INTERVAL_M = 25;
const IDLE_HEARTBEAT_MS = 120_000;

interface ActiveStream {
  orderId: string;
  connected: boolean;
}

let active: ActiveStream | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
let presenceStart: Promise<void> | null = null;
let stopWebTask: (() => void) | null = null;

/** Connection-health states the caller can surface. */
export type StreamHealth = 'connected' | 'reconnecting' | 'disconnected';
let healthListener: ((health: StreamHealth) => void) | null = null;

export function onStreamHealth(cb: ((health: StreamHealth) => void) | null): void {
  healthListener = cb;
}

function emitHealth(health: StreamHealth): void {
  if (active) active.connected = health === 'connected';
  healthListener?.(health);
}

type PermissionMode = 'check' | 'request';

async function requireBackgroundLocation(mode: PermissionMode): Promise<void> {
  let foreground = await Location.getForegroundPermissionsAsync();
  if (foreground.status !== 'granted' && mode === 'request') {
    foreground = await Location.requestForegroundPermissionsAsync();
  }
  if (foreground.status !== 'granted') {
    throw new Error(Platform.OS === 'web' ? 'BROWSER_LOCATION_PERMISSION_REQUIRED' : 'Location permission denied');
  }
  if (Platform.OS === 'web') return;

  let background = await Location.getBackgroundPermissionsAsync();
  if (background.status !== 'granted' && mode === 'request') {
    background = await Location.requestBackgroundPermissionsAsync();
  }
  if (background.status !== 'granted') {
    throw new Error(
      'Background location is required while online. Allow location all the time in Settings.',
    );
  }
}

async function taskStarted(): Promise<boolean> {
  if (Platform.OS === 'web') return stopWebTask !== null;
  return Location.hasStartedLocationUpdatesAsync(DRIVER_LOCATION_TASK).catch(() => false);
}

async function stopLocationTask(): Promise<void> {
  if (Platform.OS === 'web') {
    stopWebTask?.();
    stopWebTask = null;
    return;
  }
  if (await taskStarted()) {
    await Location.stopLocationUpdatesAsync(DRIVER_LOCATION_TASK);
  }
}

async function notificationCopy(mode: 'delivery' | 'presence') {
  const storedLocale = await AsyncStorage.getItem(DRIVER_LOCALE_STORAGE_KEY).catch(
    () => null,
  );
  return mode === 'delivery'
    ? trackingNotificationCopy(storedLocale)
    : presenceNotificationCopy(storedLocale);
}

async function startLocationTask(mode: 'delivery' | 'presence'): Promise<void> {
  if (Platform.OS === 'web') {
    stopWebTask?.();
    stopWebTask = startForegroundLocationTask(mode === 'delivery' ? 5000 : null);
    return;
  }
  const notification = await notificationCopy(mode);
  const delivery = mode === 'delivery';
  await Location.startLocationUpdatesAsync(DRIVER_LOCATION_TASK, {
    accuracy: delivery ? Location.Accuracy.Balanced : Location.Accuracy.Low,
    // A stationary driver still needs a fix. `0` plus deferred batching lets
    // iOS keep the task alive without depending on movement; Android also uses
    // the explicit time interval below.
    distanceInterval: delivery ? ACTIVE_DISTANCE_INTERVAL_M : 0,
    timeInterval: delivery ? 5_000 : IDLE_HEARTBEAT_MS,
    deferredUpdatesDistance: delivery ? ACTIVE_DISTANCE_INTERVAL_M : 0,
    deferredUpdatesInterval: delivery ? 5_000 : IDLE_HEARTBEAT_MS,
    activityType: delivery
      ? Location.ActivityType.AutomotiveNavigation
      : Location.ActivityType.OtherNavigation,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: true,
    foregroundService: {
      notificationTitle: notification.title,
      notificationBody: notification.body,
      notificationColor: '#0E7C91',
      killServiceOnDestroy: false,
    },
  });
}

async function ensureIdleLocationTask(mode: PermissionMode = 'check'): Promise<void> {
  if (await AsyncStorage.getItem(ACTIVE_ORDER_STORAGE_KEY)) return;
  if (await taskStarted()) return;
  await requireBackgroundLocation(mode);
  await startLocationTask('presence');
}

/** Start high-frequency, background-capable tracking for an active order. */
export async function startStreaming(orderId: string, mode: PermissionMode = 'check'): Promise<void> {
  const normalizedOrderId = orderId.trim();
  if (!normalizedOrderId) throw new Error('Order id is required for live tracking');
  if (active?.orderId === normalizedOrderId && (await taskStarted())) return;

  // Do not tear down working idle presence until permission is confirmed.
  await requireBackgroundLocation(mode);
  await stopLocationTask();
  await AsyncStorage.setItem(ACTIVE_ORDER_STORAGE_KEY, normalizedOrderId);
  try {
    if (Platform.OS === 'web') await pingOnce(undefined, { requireSuccess: true });
    await startLocationTask('delivery');
  } catch (error) {
    await AsyncStorage.removeItem(ACTIVE_ORDER_STORAGE_KEY);
    // Preserve availability if switching task modes failed.
    if ((await AsyncStorage.getItem(DRIVER_ONLINE_STORAGE_KEY)) === '1') {
      await ensureIdleLocationTask().catch(() => undefined);
    }
    throw error;
  }

  active = { orderId: normalizedOrderId, connected: true };
  emitHealth('connected');
  if (Platform.OS !== 'web') await pingOnce();
}

/** Stop delivery streaming and return to idle presence if the driver is online. */
export async function stopStreaming(): Promise<void> {
  await stopLocationTask();
  await AsyncStorage.removeItem(ACTIVE_ORDER_STORAGE_KEY);
  active = null;
  emitHealth('disconnected');

  if ((await AsyncStorage.getItem(DRIVER_ONLINE_STORAGE_KEY)) === '1') {
    // Completing an order must not be reported as failed just because the
    // lower-frequency task could not restart; the foreground timer still has
    // retry slack and the next home load will retry the OS task.
    await ensureIdleLocationTask().catch(() => undefined);
  }
}

interface PingOptions {
  /** The caller cannot advertise availability until the server accepts this ping. */
  requireSuccess?: boolean;
}

/** One-shot authoritative position update. Periodic beats remain best-effort by default. */
export async function pingOnce(
  status?: 'online' | 'offline' | 'on_job',
  { requireSuccess = false }: PingOptions = {},
): Promise<void> {
  if (Platform.OS === 'web' && document.visibilityState !== 'visible') {
    if (requireSuccess) throw new Error('BROWSER_LOCATION_PERMISSION_REQUIRED');
    return;
  }
  const permission = await Location.getForegroundPermissionsAsync();
  if (permission.status !== 'granted') {
    if (requireSuccess) throw new Error(Platform.OS === 'web' ? 'BROWSER_LOCATION_PERMISSION_REQUIRED' : 'Location permission denied');
    return;
  }
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  if (Platform.OS === 'web' && document.visibilityState !== 'visible') {
    if (requireSuccess) throw new Error('BROWSER_LOCATION_PERMISSION_REQUIRED');
    return;
  }
  if (!fixIsRecent(pos.timestamp, Date.now())) {
    if (requireSuccess) throw new Error('A fresh location is required to go online');
    return;
  }
  try {
    const { error } = await getSupabase().rpc('driver_ping', {
      p_lng: pos.coords.longitude,
      p_lat: pos.coords.latitude,
      p_status: status ?? '',
    });
    if (error) throw error;
  } catch (error) {
    if (requireSuccess) throw error;
    // The next foreground or OS-backed beat retries within the freshness slack.
  }
}

// Android permission screens also resume the app. Only a running shift needs a fix.
export async function refreshLocationOnResume(): Promise<void> {
  if (!active && !heartbeat) return;
  await pingOnce();
}

export function isStreaming(orderId?: string): boolean {
  if (!active) return false;
  return orderId ? active.orderId === orderId : true;
}

/**
 * Keep a foreground beat for immediacy and an OS task for suspended/background
 * execution. The persisted marker is also read by the headless task.
 */
async function startIdlePresence(mode: PermissionMode): Promise<void> {
  await AsyncStorage.setItem(DRIVER_ONLINE_STORAGE_KEY, '1');
  try {
    await ensureIdleLocationTask(mode);
    // A running OS task only proves setup succeeded. Do not advertise the
    // driver as available until a foreground fix reached driver_ping too.
    if (!isStreaming()) await pingOnce(undefined, { requireSuccess: true });
    if (!heartbeat) {
      heartbeat = setInterval(() => {
        if (isStreaming()) return;
        void pingOnce();
      }, IDLE_HEARTBEAT_MS);
    }
  } catch (error) {
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    await AsyncStorage.removeItem(DRIVER_ONLINE_STORAGE_KEY);
    // Roll back an idle task started (or inherited) for this availability
    // attempt, but never tear down an active delivery's tracking task.
    if (!(await AsyncStorage.getItem(ACTIVE_ORDER_STORAGE_KEY))) {
      await stopLocationTask().catch(() => undefined);
    }
    throw error;
  }
}

export async function startIdleHeartbeat(mode: PermissionMode = 'check'): Promise<void> {
  if (presenceStart) return presenceStart;
  presenceStart = startIdlePresence(mode);
  try {
    await presenceStart;
  } finally {
    presenceStart = null;
  }
}

/** Clear online intent and stop idle tracking. Active delivery cleanup is separate. */
export async function stopIdleHeartbeat(): Promise<void> {
  if (presenceStart) await presenceStart.catch(() => undefined);
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  await AsyncStorage.removeItem(DRIVER_ONLINE_STORAGE_KEY);
  if (!(await AsyncStorage.getItem(ACTIVE_ORDER_STORAGE_KEY))) {
    await stopLocationTask();
  }
}

/** Test/diagnostic seam. */
export function isIdleHeartbeatRunning(): boolean {
  return heartbeat !== null;
}
