import * as Location from 'expo-location';
import { Platform } from 'react-native';

export type LocationPoint = { lat: number; lng: number };
export type LocationResult =
  | { status: 'located'; point: LocationPoint; accuracy: number }
  | { status: 'unavailable' | 'denied' | 'imprecise' | 'failed' | 'cancelled' };

const FIX_TIMEOUT_MS = 10_000;
const MAX_FIX_AGE_MS = 15_000;
/** A delivery pin must be precise. Ranking nearby restaurants tolerates an
 * approximate fix (iOS "Precise Location" off, indoors), but not a city-wide one. */
export type LocationPrecision = 'pin' | 'area';
export const PIN_ACCURACY_METERS = 100;
const MAX_ACCURACY_METERS: Record<LocationPrecision, number> = { pin: PIN_ACCURACY_METERS, area: 5_000 };

// Expo and browser one-shot reads have no cancellation handle. Bound each
// stage separately so a late permission grant cannot start a new GPS read.
async function bounded<T>(work: Promise<T>, signal: AbortSignal, timeoutMs: number) {
  let interrupt!: () => void;
  const interrupted = new Promise<null>(resolve => { interrupt = () => resolve(null); });
  const timer = setTimeout(interrupt, timeoutMs);
  signal.addEventListener('abort', interrupt);
  try {
    return await Promise.race([work, interrupted]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', interrupt);
  }
}

function browserFix(precision: LocationPrecision) {
  // Expo's web provider defaults to an unlimited cache age. A direct read
  // also lets a user-initiated request work in browsers without Permissions.
  return new Promise<GeolocationPosition>((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      maximumAge: 0,
      enableHighAccuracy: precision === 'pin',
      timeout: FIX_TIMEOUT_MS,
    });
  });
}

/** Read once while the screen is active. Only an explicit tap may prompt. */
export async function locateDevice(
  mode: 'silent' | 'request', signal: AbortSignal, precision: LocationPrecision = 'pin',
): Promise<LocationResult> {
  if (signal.aborted) return { status: 'cancelled' };
  const web = Platform.OS === 'web';
  try {
    if (web && (typeof navigator === 'undefined' || !navigator.geolocation)) return { status: 'unavailable' };
    if (!web || mode === 'silent') {
      const permission = await bounded(
        mode === 'silent'
          ? Location.getForegroundPermissionsAsync().catch(() => null)
          : Location.requestForegroundPermissionsAsync(),
        signal,
        mode === 'silent' ? 3_000 : 30_000,
      );
      if (signal.aborted) return { status: 'cancelled' };
      if (permission?.status === 'denied') return { status: 'denied' };
      if (permission?.status !== 'granted') return { status: mode === 'silent' ? 'unavailable' : 'failed' };
    }

    const fix = await bounded<GeolocationPosition | Location.LocationObject>(
      web ? browserFix(precision) : Location.getCurrentPositionAsync({
        accuracy: precision === 'pin' ? Location.Accuracy.High : Location.Accuracy.Balanced,
        mayShowUserSettingsDialog: mode === 'request',
      }),
      signal,
      FIX_TIMEOUT_MS,
    );
    if (signal.aborted) return { status: 'cancelled' };
    if (!fix) return { status: 'failed' };
    const { latitude: lat, longitude: lng, accuracy } = fix.coords;
    const age = Date.now() - fix.timestamp;
    if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180 ||
        !Number.isFinite(fix.timestamp) || age < -1_000 || age > MAX_FIX_AGE_MS) {
      return { status: 'failed' };
    }
    if (accuracy == null || !Number.isFinite(accuracy) || accuracy <= 0 || accuracy > MAX_ACCURACY_METERS[precision]) {
      return { status: 'imprecise' };
    }
    return { status: 'located', point: { lat, lng }, accuracy };
  } catch (error) {
    if (signal.aborted) return { status: 'cancelled' };
    const code = (error as { code?: unknown } | null)?.code;
    if (code === 1 || code === 'ERR_LOCATION_UNAUTHORIZED' || code === 'ERR_DENIED_FOREGROUND_LOCATION_PERMISSION') {
      return { status: 'denied' };
    }
    return { status: 'failed' };
  }
}
