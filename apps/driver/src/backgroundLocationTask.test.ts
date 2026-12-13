import { beforeEach, expect, it, vi } from 'vitest';
import type { LocationObject } from 'expo-location';

const mock = vi.hoisted(() => ({
  store: new Map<string, string>(),
  review: false,
  define: vi.fn(),
  rpc: vi.fn(async () => ({ error: null })),
  send: vi.fn(async () => 'ok'),
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => mock.store.get(key) ?? null,
    setItem: async (key: string, value: string) => { mock.store.set(key, value); },
  },
}));
vi.mock('expo-task-manager', () => ({
  isTaskDefined: () => false,
  defineTask: mock.define,
}));
vi.mock('./supabase', () => ({
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: { user: {
      id: 'device-owner', app_metadata: { sharmeats_driver_demo: mock.review },
    } } } }) },
    rpc: mock.rpc,
    channel: () => ({
      subscribe: (callback: (status: string) => void) => callback('SUBSCRIBED'),
      send: mock.send,
    }),
    removeChannel: async () => undefined,
  }),
}));

import { ACTIVE_ORDER_STORAGE_KEY, DRIVER_ONLINE_STORAGE_KEY } from './backgroundLocationTask';

const run = (locations: Partial<LocationObject>[]) => mock.define.mock.calls[0][1]({ data: { locations } });
const fix = (timestamp: number) => ({
  timestamp,
  coords: { latitude: 27.9, longitude: 34.3, accuracy: 15, altitude: null, altitudeAccuracy: null, heading: null, speed: null },
});
beforeEach(() => {
  mock.review = false;
  mock.store.clear();
  mock.rpc.mockClear();
  mock.send.mockClear();
});

it('measures an active-order fix even just after an idle heartbeat', async () => {
  const time = Date.now();
  mock.store.set(ACTIVE_ORDER_STORAGE_KEY, 'order');
  mock.store.set('@sharmeats/driver/last-authoritative-ping', String(time));
  await run([fix(time)]);
  expect(mock.rpc).toHaveBeenCalledTimes(1);
  expect(mock.rpc).toHaveBeenCalledWith('record_delivery_fix', {
    p_order_id: 'order', p_at: new Date(time).toISOString(), p_lat: 27.9, p_lng: 34.3, p_accuracy_m: 15,
  });
  expect(mock.send).toHaveBeenCalledOnce();
});

it('keeps between-job presence and stale batches out of the route meter', async () => {
  mock.store.set(DRIVER_ONLINE_STORAGE_KEY, '1');
  await run([fix(Date.now())]);
  expect(mock.rpc).toHaveBeenCalledTimes(1);
  expect(mock.rpc).toHaveBeenCalledWith('driver_ping', expect.any(Object));
  mock.rpc.mockClear();
  mock.store.set(ACTIVE_ORDER_STORAGE_KEY, 'next-order');
  await run([fix(Date.now() - 300_000)]);
  expect(mock.rpc).not.toHaveBeenCalled();
  expect(mock.send).not.toHaveBeenCalled();
});

it('discards old device tracking markers during a review shift', async () => {
  mock.review = true;
  mock.store.set(ACTIVE_ORDER_STORAGE_KEY, 'previous-account');
  mock.store.set(DRIVER_ONLINE_STORAGE_KEY, '1');
  await run([fix(Date.now())]);
  expect(mock.rpc).not.toHaveBeenCalled();
  expect(mock.send).not.toHaveBeenCalled();
});
