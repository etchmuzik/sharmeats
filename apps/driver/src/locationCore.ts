export const AUTHORITATIVE_PING_INTERVAL_MS = 25_000;

export interface RawLocationFix {
  timestamp: number;
  coords: {
    latitude: number;
    longitude: number;
    heading?: number | null;
    accuracy?: number | null;
  };
}

export interface DriverLocationPayload {
  lat: number;
  lng: number;
  heading?: number;
  at: number;
}

function isValidFix(fix: RawLocationFix): boolean {
  const { latitude, longitude } = fix.coords;
  return (
    Number.isFinite(fix.timestamp) &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

/** Android/iOS may deliver several deferred fixes at once; publish only the newest valid one. */
export function latestValidFix(fixes: RawLocationFix[]): RawLocationFix | null {
  return fixes
    .filter(isValidFix)
    .reduce<RawLocationFix | null>(
      (latest, candidate) =>
        latest === null || candidate.timestamp > latest.timestamp ? candidate : latest,
      null,
    );
}

export function authoritativePingDue(lastPingAt: number | null, now: number): boolean {
  return lastPingAt === null || now - lastPingAt >= AUTHORITATIVE_PING_INTERVAL_MS;
}

export function toBroadcastPayload(fix: RawLocationFix): DriverLocationPayload {
  const rawHeading = fix.coords.heading;
  const heading =
    typeof rawHeading === 'number' && Number.isFinite(rawHeading) && rawHeading >= 0
      ? ((rawHeading % 360) + 360) % 360
      : undefined;
  return {
    lat: fix.coords.latitude,
    lng: fix.coords.longitude,
    ...(heading === undefined ? {} : { heading }),
    at: fix.timestamp,
  };
}

/** An OS batch can arrive after connectivity returns or a new order starts. */
export function fixIsRecent(timestamp: number, now: number): boolean {
  return Number.isFinite(timestamp) && timestamp >= now - 120_000 && timestamp <= now + 5_000;
}

export function deliveryFix(orderId: string, fix: RawLocationFix, now: number) {
  const accuracy = fix.coords.accuracy;
  if (!fixIsRecent(fix.timestamp, now) || !isValidFix(fix) ||
      typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 65) {
    return null;
  }
  return {
    p_order_id: orderId,
    p_at: new Date(fix.timestamp).toISOString(),
    p_lat: fix.coords.latitude,
    p_lng: fix.coords.longitude,
    p_accuracy_m: accuracy,
  };
}
