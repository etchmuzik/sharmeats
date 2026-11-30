import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  platform: { OS: 'android' },
  store: new Map<string, string>(),
  taskStarted: false,
  startLocation: vi.fn(),
  stopLocation: vi.fn(),
  foregroundPermission: vi.fn(),
  requestForeground: vi.fn(),
  requestBackground: vi.fn(),
  currentPosition: vi.fn(),
  backgroundPermission: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('react-native', () => ({ Platform: h.platform }));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => h.store.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      h.store.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      h.store.delete(key);
    }),
  },
}));

vi.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, Low: 1 },
  ActivityType: { AutomotiveNavigation: 1, OtherNavigation: 2 },
  getForegroundPermissionsAsync: h.foregroundPermission,
  getBackgroundPermissionsAsync: h.backgroundPermission,
  requestForegroundPermissionsAsync: h.requestForeground,
  requestBackgroundPermissionsAsync: h.requestBackground,
  getCurrentPositionAsync: h.currentPosition,
  hasStartedLocationUpdatesAsync: vi.fn(async () => h.taskStarted),
  startLocationUpdatesAsync: h.startLocation.mockImplementation(async () => {
    h.taskStarted = true;
  }),
  stopLocationUpdatesAsync: h.stopLocation.mockImplementation(async () => {
    h.taskStarted = false;
  }),
}));

vi.mock('./backgroundLocationTask', () => ({
  ACTIVE_ORDER_STORAGE_KEY: '@test/active-order',
  DRIVER_ONLINE_STORAGE_KEY: '@test/online',
  DRIVER_LOCATION_TASK: 'test-driver-location',
}));

vi.mock('./supabase', () => ({
  getSupabase: () => ({ rpc: h.rpc }),
}));

vi.mock('./i18n', () => ({
  DRIVER_LOCALE_STORAGE_KEY: '@test/locale',
  trackingNotificationCopy: () => ({ title: 'Delivery', body: 'Tracking' }),
  presenceNotificationCopy: () => ({ title: 'Online', body: 'Ready for offers' }),
}));

import {
  isIdleHeartbeatRunning,
  refreshLocationOnResume,
  startIdleHeartbeat,
  startStreaming,
  stopIdleHeartbeat,
  stopStreaming,
} from './location';

describe('driver idle presence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    h.store.clear();
    h.taskStarted = false;
    h.startLocation.mockClear();
    h.stopLocation.mockClear();
    h.foregroundPermission.mockReset().mockResolvedValue({ status: 'granted' });
    h.backgroundPermission.mockReset().mockResolvedValue({ status: 'granted' });
    h.requestForeground.mockReset().mockResolvedValue({ status: 'granted' });
    h.requestBackground.mockReset().mockResolvedValue({ status: 'granted' });
    h.currentPosition.mockReset().mockImplementation(async () => ({ timestamp: Date.now(), coords: { longitude: 34.3, latitude: 27.9 } }));
    h.rpc.mockReset().mockResolvedValue({ error: null });
  });

  afterEach(async () => {
    await stopIdleHeartbeat();
    vi.useRealTimers();
  });

  it('confirms a foreground fix before browser pickup without requesting native background access', async () => {
    h.platform.OS = 'web';
    const tab = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', tab);
    try {
      await startStreaming('browser-pickup', 'request');
      expect(h.store.get('@test/active-order')).toBe('browser-pickup');
      expect(h.rpc).toHaveBeenCalledWith('driver_ping', { p_lat: 27.9, p_lng: 34.3, p_status: '' });
      expect(h.backgroundPermission).not.toHaveBeenCalled();
      expect(h.requestBackground).not.toHaveBeenCalled();
      expect(h.startLocation).not.toHaveBeenCalled();
    } finally {
      await stopStreaming();
      h.platform.OS = 'android';
      vi.unstubAllGlobals();
    }
  });

  it('persists online intent and starts an OS-backed task for a pocketed phone', async () => {
    await startIdleHeartbeat();

    expect(h.store.get('@test/online')).toBe('1');
    expect(h.startLocation).toHaveBeenCalledWith(
      'test-driver-location',
      expect.objectContaining({
        pausesUpdatesAutomatically: false,
        distanceInterval: 0,
        timeInterval: expect.any(Number),
      }),
    );
    const options = h.startLocation.mock.calls[0]?.[1] as { timeInterval: number };
    expect(options.timeInterval).toBeLessThan(300_000 / 2);
  });

  it('keeps a cached foreground coordinate from advertising a driver as online', async () => {
    h.currentPosition.mockResolvedValue({ timestamp: Date.now() - 180_000, coords: { longitude: 34.3, latitude: 27.9 } });
    await expect(startIdleHeartbeat()).rejects.toThrow('A fresh location is required');
    expect(h.rpc).not.toHaveBeenCalled();
    expect(isIdleHeartbeatRunning()).toBe(false);
  });

  it('does not stack background tasks when started twice', async () => {
    await startIdleHeartbeat();
    await startIdleHeartbeat();

    expect(h.startLocation).toHaveBeenCalledTimes(1);
  });

  it('stops the OS task and clears online intent when going offline', async () => {
    await startIdleHeartbeat();
    await stopIdleHeartbeat();

    expect(h.store.has('@test/online')).toBe(false);
    expect(h.stopLocation).toHaveBeenCalledTimes(1);
  });

  it('switches to delivery tracking, then resumes idle presence after handoff', async () => {
    await startIdleHeartbeat();
    h.startLocation.mockClear();

    await startStreaming('order-1');
    expect(h.store.get('@test/active-order')).toBe('order-1');
    expect(h.startLocation).toHaveBeenCalledTimes(1);

    h.startLocation.mockClear();
    await stopStreaming();
    expect(h.store.has('@test/active-order')).toBe(false);
    expect(h.store.get('@test/online')).toBe('1');
    expect(h.startLocation).toHaveBeenCalledTimes(1);
  });

  it('keeps a foreground heartbeat as a supplement to the OS task', async () => {
    await startIdleHeartbeat();
    h.rpc.mockClear();

    await vi.advanceTimersByTimeAsync(120_000);

    expect(h.rpc).toHaveBeenCalledWith('driver_ping', {
      p_lng: 34.3,
      p_lat: 27.9,
      p_status: '',
    });
  });

  it('does not touch location when Android resumes an offline driver', async () => {
    await refreshLocationOnResume();

    expect(h.foregroundPermission).not.toHaveBeenCalled();
    expect(h.currentPosition).not.toHaveBeenCalled();
    expect(h.requestForeground).not.toHaveBeenCalled();
  });

  it('does not re-enter location setup when returning from a permission dialog', async () => {
    h.foregroundPermission.mockResolvedValueOnce({ status: 'undetermined' });
    h.backgroundPermission.mockResolvedValueOnce({ status: 'undetermined' });
    h.requestBackground.mockImplementation(async () => {
      await refreshLocationOnResume();
      expect(h.currentPosition).not.toHaveBeenCalled();
      return { status: 'granted' };
    });

    await startIdleHeartbeat('request');

    expect(h.requestForeground).toHaveBeenCalledTimes(1);
    expect(h.requestBackground).toHaveBeenCalledTimes(1);
    expect(h.currentPosition).toHaveBeenCalledTimes(1);
    expect(h.startLocation).toHaveBeenCalledTimes(1);
  });

  it('reuses granted permissions across online and active-delivery resumes', async () => {
    await startIdleHeartbeat('request');
    h.rpc.mockClear();
    await refreshLocationOnResume();
    expect(h.rpc).toHaveBeenCalledTimes(1);

    await startStreaming('order-1', 'request');
    h.rpc.mockClear();
    await refreshLocationOnResume();
    expect(h.rpc).toHaveBeenCalledTimes(1);
    expect(h.requestForeground).not.toHaveBeenCalled();
    expect(h.requestBackground).not.toHaveBeenCalled();
    await stopStreaming();
  });

  it('does not request revoked grants on automatic tracking recovery', async () => {
    h.backgroundPermission.mockResolvedValue({ status: 'denied' });

    await expect(startIdleHeartbeat()).rejects.toThrow('Background location is required');
    await expect(startStreaming('order-1')).rejects.toThrow('Background location is required');
    expect(h.requestBackground).not.toHaveBeenCalled();
    expect(h.startLocation).not.toHaveBeenCalled();
  });

  it('rolls back initial availability when foreground location permission is denied', async () => {
    // A pre-existing task bypasses ensureIdleLocationTask's permission check.
    // The initial authoritative ping still has to prove that location can be read.
    h.taskStarted = true;
    h.foregroundPermission.mockResolvedValue({ status: 'denied' });

    await expect(startIdleHeartbeat()).rejects.toThrow('Location permission denied');

    expect(h.store.has('@test/online')).toBe(false);
    expect(isIdleHeartbeatRunning()).toBe(false);
    expect(h.stopLocation).toHaveBeenCalledWith('test-driver-location');
  });

  it('rolls back initial availability when driver_ping returns an error response', async () => {
    h.rpc.mockResolvedValue({ error: new Error('driver_ping rejected') });

    await expect(startIdleHeartbeat()).rejects.toThrow('driver_ping rejected');

    expect(h.store.has('@test/online')).toBe(false);
    expect(isIdleHeartbeatRunning()).toBe(false);
    expect(h.stopLocation).toHaveBeenCalledWith('test-driver-location');
  });
});
