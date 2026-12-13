import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Order, OrderSyncStatus } from '../data/types';
import type { OrderUpdate } from '../lib/orderAttention';
import { useOrderUpdates } from './useOrderUpdates';

type Snapshot = { owner: number; failed: boolean; items: OrderUpdate[] } | null;
const ui = vi.hoisted(() => ({
  owner: 1, app: 'active', snapshot: null as Snapshot,
  blur: undefined as (() => void) | undefined,
  change: undefined as ((state: string) => void) | undefined,
  next: undefined as ((order: Order) => void) | undefined,
  sync: undefined as ((state: OrderSyncStatus) => void) | undefined,
  listActive: vi.fn(), itemRecovery: vi.fn(), unsubscribe: vi.fn(),
}));

vi.mock('expo-router', () => ({
  useFocusEffect: (effect: () => () => void) => { if (!ui.blur) ui.blur = effect(); },
}));
vi.mock('react', () => ({
  useCallback: (cb: unknown) => cb,
  useEffect: () => {},
  useState: (initial: unknown) => initial === null ? [ui.snapshot, (next: Snapshot | ((prev: Snapshot) => Snapshot)) => {
    ui.snapshot = typeof next === 'function' ? next(ui.snapshot) : next;
  }] : [typeof initial === 'function' ? initial() : initial, vi.fn()],
}));
vi.mock('react-native', () => ({
  AppState: {
    get currentState() { return ui.app; },
    addEventListener: (_: string, listener: typeof ui.change) => {
      ui.change = listener;
      return { remove: () => { ui.change = undefined; } };
    },
  },
}));
vi.mock('../store/session', () => ({
  useSession: Object.assign(() => ui.owner, { getState: () => ({ favoriteIdentityVersion: ui.owner }) }),
}));
vi.mock('../data/handoffContact', () => ({ getHandoffContact: vi.fn() }));
vi.mock('../data', () => ({
  isBackendLive: true,
  db: { orders: {
    listActive: ui.listActive, itemRecovery: ui.itemRecovery,
    subscribe: (_: string, onOrder: typeof ui.next, _surface: string, onSync: typeof ui.sync) => {
      ui.next = onOrder;
      ui.sync = onSync;
      return ui.unsubscribe;
    },
  } },
}));

const order = { id: 'a', userId: 'u', status: 'preparing', itemRecoveryId: 'p' } as Order;
const proposal = () => ({ id: 'p', order_id: 'a', status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString() });
const screen = () => useOrderUpdates('banner');

beforeEach(() => {
  vi.useFakeTimers();
  ui.owner = 1;
  ui.snapshot = null;
  ui.app = 'active';
  ui.listActive.mockReset().mockResolvedValue([order]);
  ui.itemRecovery.mockReset().mockImplementation(async () => proposal());
  ui.unsubscribe.mockClear();
});
afterEach(() => {
  ui.blur?.();
  ui.blur = undefined;
  vi.useRealTimers();
});

it('recovers an initial outage without a push, then stops retrying', async () => {
  ui.listActive.mockRejectedValueOnce(Error('offline'));
  expect(screen().loading).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(screen().failed).toBe(true);
  await vi.advanceTimersByTimeAsync(3_000);
  expect(screen().updates[0].reply?.kind).toBe('kitchen');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ui.listActive).toHaveBeenCalledTimes(2);
  expect(ui.itemRecovery).toHaveBeenCalledOnce();
});

it('retains verified order details without a stale reply during resume and a failed refresh', async () => {
  screen();
  await vi.advanceTimersByTimeAsync(0);
  expect(screen().updates[0].reply?.kind).toBe('kitchen');
  ui.change?.('background');
  expect(ui.unsubscribe).toHaveBeenCalledOnce();
  ui.listActive.mockRejectedValueOnce(Error('offline'));
  ui.change?.('active');
  expect(screen().updates).toEqual([{ order, reply: null }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(screen()).toMatchObject({ failed: true, updates: [{ order, reply: null }] });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(screen().updates[0].reply?.kind).toBe('kitchen');
});

it('rechecks a failed request independently of an otherwise healthy subscription', async () => {
  ui.itemRecovery.mockRejectedValueOnce(Error('timeout'));
  screen();
  await vi.advanceTimersByTimeAsync(0);
  expect(screen()).toMatchObject({ failed: true, updates: [{ order, reply: null }] });
  await vi.advanceTimersByTimeAsync(3_000);
  expect(screen().updates[0].reply?.kind).toBe('kitchen');
  expect(ui.listActive).toHaveBeenCalledOnce();
  expect(ui.unsubscribe).not.toHaveBeenCalled();
});

it('bounds repeated failures and does no work while in the background or blurred', async () => {
  ui.app = 'background';
  ui.itemRecovery.mockRejectedValue(Error('offline'));
  screen();
  expect(ui.listActive).not.toHaveBeenCalled();
  ui.change?.('active');
  await vi.advanceTimersByTimeAsync(90_000);
  expect(ui.itemRecovery).toHaveBeenCalledTimes(4);
  ui.listActive.mockRejectedValue(Error('offline'));
  ui.change?.('active');
  await vi.advanceTimersByTimeAsync(90_000);
  expect(ui.listActive).toHaveBeenCalledTimes(5);
  ui.change?.('active');
  await vi.advanceTimersByTimeAsync(0);
  ui.change?.('background');
  await vi.advanceTimersByTimeAsync(90_000);
  expect(ui.listActive).toHaveBeenCalledTimes(6);
  ui.change?.('active');
  await vi.advanceTimersByTimeAsync(0);
  ui.blur?.();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(ui.listActive).toHaveBeenCalledTimes(7);
});

it('ignores out-of-date replies after an offline event, terminal transition or identity switch', async () => {
  screen();
  await vi.advanceTimersByTimeAsync(0);
  ui.next?.(order);
  ui.sync?.('offline');
  await vi.advanceTimersByTimeAsync(0);
  expect(screen()).toMatchObject({ failed: true, updates: [{ order, reply: null }] });
  ui.next?.(order);
  ui.next?.({ ...order, status: 'delivered' });
  await vi.advanceTimersByTimeAsync(0);
  expect(screen().updates).toEqual([]);
  ui.change?.('active');
  await vi.advanceTimersByTimeAsync(0);
  expect(screen().updates[0].reply?.kind).toBe('kitchen');
  ui.owner++;
  expect(screen().updates).toEqual([]);
  ui.blur?.();
  ui.blur = undefined;
  ui.listActive.mockRejectedValue(Error('offline'));
  screen();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(screen()).toMatchObject({ failed: true, updates: [] });
});
