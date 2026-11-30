import { describe, expect, it } from 'vitest';
import {
  authoritativePingDue,
  deliveryFix,
  fixIsRecent,
  latestValidFix,
  toBroadcastPayload,
  type RawLocationFix,
} from './locationCore';

const fix = (
  latitude: number,
  longitude: number,
  timestamp: number,
  heading: number | null = null,
): RawLocationFix => ({
  timestamp,
  coords: { latitude, longitude, heading },
});

describe('driver background-location core', () => {
  it('selects the newest valid fix from an OS-delivered batch', () => {
    expect(
      latestValidFix([
        fix(27.9, 34.3, 100),
        fix(Number.NaN, 34.4, 300),
        fix(27.91, 34.31, 200, 145),
      ]),
    ).toEqual(fix(27.91, 34.31, 200, 145));
  });

  it('rejects impossible coordinates so they never reach Realtime or PostGIS', () => {
    expect(latestValidFix([fix(91, 34.3, 100), fix(27.9, 181, 200)])).toBeNull();
  });

  it('keeps the authoritative database write on the 25-second throttle', () => {
    expect(authoritativePingDue(null, 30_000)).toBe(true);
    expect(authoritativePingDue(10_000, 34_999)).toBe(false);
    expect(authoritativePingDue(10_000, 35_000)).toBe(true);
  });

  it('keeps deferred fixes from refreshing presence or measuring the next trip', () => {
    expect(fixIsRecent(29_999, 150_000)).toBe(false);
    expect(fixIsRecent(155_001, 150_000)).toBe(false);
    const sample = {timestamp: 149_000, coords: {latitude: 27.9, longitude: 34.3, accuracy: 12}};
    expect(deliveryFix('order', sample, 150_000)).toEqual({
      p_order_id: 'order', p_at: new Date(149_000).toISOString(), p_lat: 27.9, p_lng: 34.3, p_accuracy_m: 12,
    });
    expect(deliveryFix('order', {...sample, coords: {...sample.coords, accuracy: 80}}, 150_000)).toBeNull();
    expect(deliveryFix('order', sample, 300_000)).toBeNull();
    expect(deliveryFix('order', fix(27.9, 34.3, 149_000), 150_000)).toBeNull();
  });

  it('normalizes heading and preserves the fix timestamp for stale-marker detection', () => {
    expect(toBroadcastPayload(fix(27.9, 34.3, 123_456, -1))).toEqual({
      lat: 27.9,
      lng: 34.3,
      at: 123_456,
    });
    expect(toBroadcastPayload(fix(27.9, 34.3, 123_456, 361))).toEqual({
      lat: 27.9,
      lng: 34.3,
      heading: 1,
      at: 123_456,
    });
  });
});
