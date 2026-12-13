import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { locateDevice } from './deviceLocation';

const device = vi.hoisted(() => ({
  os: 'android',
  permission: vi.fn(),
  request: vi.fn(),
  fix: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { get OS() { return device.os; } } }));
vi.mock('expo-location', () => ({
  Accuracy: { Balanced: 3, High: 4 },
  getForegroundPermissionsAsync: device.permission,
  requestForegroundPermissionsAsync: device.request,
  getCurrentPositionAsync: device.fix,
}));

const coords = { latitude: 27.9158, longitude: 34.3299, accuracy: 12 };
const located = { status: 'located', point: { lat: 27.9158, lng: 34.3299 }, accuracy: 12 };
const locate = (mode: 'silent' | 'request' = 'silent') => locateDevice(mode, new AbortController().signal);

beforeEach(() => {
  vi.useFakeTimers();
  device.os = 'android';
  device.permission.mockResolvedValue({ status: 'granted' });
  device.request.mockResolvedValue({ status: 'granted' });
  device.fix.mockResolvedValue({ coords, timestamp: Date.now() });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('reads once with a prior grant and suppresses Android settings dialogs', async () => {
  expect(await locate()).toEqual(located);
  expect(device.permission).toHaveBeenCalledOnce();
  expect(device.request).not.toHaveBeenCalled();
  expect(device.fix).toHaveBeenCalledExactlyOnceWith({ accuracy: 4, mayShowUserSettingsDialog: false });
  expect(vi.getTimerCount()).toBe(0);
});

it.each([['undetermined', 'unavailable'], ['denied', 'denied']])(
  'never prompts or starts GPS on a silent %s result', async (status, expected) => {
    device.permission.mockResolvedValue({ status });
    expect(await locate()).toEqual({ status: expected });
    expect(device.request).not.toHaveBeenCalled();
    expect(device.fix).not.toHaveBeenCalled();
  },
);

it('prompts only for foreground access and honors an explicit refusal', async () => {
  device.os = 'ios';
  device.request.mockResolvedValueOnce({ status: 'denied' });
  expect(await locate('request')).toEqual({ status: 'denied' });
  expect(device.fix).not.toHaveBeenCalled();
  expect(await locate('request')).toEqual(located);
  expect(device.fix).toHaveBeenCalledOnce();
});

it.each([
  [{ latitude: NaN }, 'failed'],
  [{ latitude: 95 }, 'failed'],
  [{ longitude: -181 }, 'failed'],
  [{ accuracy: null }, 'imprecise'],
  [{ accuracy: -1 }, 'imprecise'],
  [{ accuracy: Infinity }, 'imprecise'],
  [{ accuracy: 101 }, 'imprecise'],
] as const)('withholds an unreliable pin for %o', async (change, status) => {
  device.fix.mockResolvedValue({ coords: { ...coords, ...change }, timestamp: Date.now() });
  expect(await locate()).toEqual({ status });
});

it.each([-60_000, 60_000, NaN])('discards invalid or stale timestamps (%s)', async offset => {
  device.fix.mockResolvedValue({ coords, timestamp: Date.now() + offset });
  expect(await locate()).toEqual({ status: 'failed' });
});

it('times out a stalled prompt and ignores its late grant', async () => {
  let grant!: (response: { status: string }) => void;
  device.request.mockReturnValue(new Promise(resolve => { grant = resolve; }));
  const pending = locate('request');
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await pending).toEqual({ status: 'failed' });
  grant({ status: 'granted' });
  await vi.advanceTimersByTimeAsync(0);
  expect(device.fix).not.toHaveBeenCalled();
});

it('does not use a cached position after a failed or stalled read', async () => {
  device.fix.mockRejectedValueOnce(new Error('GPS off')).mockReturnValueOnce(new Promise(() => {}));
  expect(await locate()).toEqual({ status: 'failed' });
  const pending = locate();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await pending).toEqual({ status: 'failed' });
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels before the prompt, between stages, or while locating without waiting for GPS', async () => {
  const before = new AbortController();
  before.abort();
  expect(await locateDevice('request', before.signal)).toEqual({ status: 'cancelled' });
  expect(device.request).not.toHaveBeenCalled();

  const during = new AbortController();
  const checking = locateDevice('silent', during.signal);
  during.abort();
  expect(await checking).toEqual({ status: 'cancelled' });
  expect(device.fix).not.toHaveBeenCalled();

  const after = new AbortController();
  device.fix.mockReturnValue(new Promise(() => {}));
  const pending = locateDevice('silent', after.signal);
  await vi.advanceTimersByTimeAsync(0);
  expect(device.fix).toHaveBeenCalledOnce();
  after.abort();
  expect(await pending).toEqual({ status: 'cancelled' });
  expect(vi.getTimerCount()).toBe(0);
});

it('avoids a silent web prompt without Permissions API but still allows one fresh read on tap', async () => {
  device.os = 'web';
  device.permission.mockRejectedValue(new Error('Permissions API unavailable'));
  const getCurrentPosition = vi.fn(success => success({ coords, timestamp: Date.now() }));
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } });
  expect(await locate()).toEqual({ status: 'unavailable' });
  expect(getCurrentPosition).not.toHaveBeenCalled();
  expect(await locate('request')).toEqual(located);
  expect(device.request).not.toHaveBeenCalled();
  expect(getCurrentPosition).toHaveBeenCalledExactlyOnceWith(expect.any(Function), expect.any(Function), {
    maximumAge: 0, enableHighAccuracy: true, timeout: 10_000,
  });
});

it('handles missing browser geolocation and a denial at the time of the read', async () => {
  device.os = 'web';
  vi.stubGlobal('navigator', {});
  expect(await locate('request')).toEqual({ status: 'unavailable' });
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: vi.fn((_, reject) => reject({ code: 1 })) } });
  expect(await locate()).toEqual({ status: 'denied' });
});

it('accepts an approximate fix for area suggestions but never for a delivery pin', async () => {
  device.fix.mockResolvedValue({ coords: { ...coords, accuracy: 2_500 }, timestamp: Date.now() });
  expect(await locateDevice('silent', new AbortController().signal, 'area')).toEqual({
    status: 'located', point: located.point, accuracy: 2_500,
  });
  expect(device.fix).toHaveBeenLastCalledWith({ accuracy: 3, mayShowUserSettingsDialog: false });
  expect(await locate()).toEqual({ status: 'imprecise' });
});

it('still withholds a city-wide area fix', async () => {
  device.fix.mockResolvedValue({ coords: { ...coords, accuracy: 5_001 }, timestamp: Date.now() });
  expect(await locateDevice('silent', new AbortController().signal, 'area')).toEqual({ status: 'imprecise' });
});
