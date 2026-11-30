import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({ read: vi.fn(), remove: vi.fn(), rpc: vi.fn(),
  status: (_status: string) => {}, change: (_payload: { new: unknown }) => {},
}));
vi.mock('./client', () => ({ getSupabase: () => ({
  getChannels: () => [], removeChannel: harness.remove, rpc: harness.rpc,
  channel: () => ({ on: (_kind: string, _filter: unknown, cb: typeof harness.change) => {
    harness.change = cb;
    return { subscribe: (status: typeof harness.status) => { harness.status = status; return {}; } };
  } }),
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: harness.read }) }) }),
}) }));
vi.mock('./mappers', async (load) => ({ ...await load<typeof import('./mappers')>(), rowToOrder: (row: unknown) => row }));
import { ordersRepoSupabase } from './orders';

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => vi.useRealTimers());

it('recovers through reads when push and the status socket are unavailable, then stops after unsubscribe', async () => {
  harness.read.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { status: 'ready' } });
  const receive = vi.fn(), sync = vi.fn();
  const unsubscribe = ordersRepoSupabase.subscribe('order', receive, 'tracking', sync);
  harness.status('CHANNEL_ERROR');
  await vi.advanceTimersByTimeAsync(0);
  expect(sync).toHaveBeenLastCalledWith('offline');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(receive).toHaveBeenLastCalledWith({ status: 'ready' });
  expect(sync).toHaveBeenLastCalledWith('polling');
  unsubscribe();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(harness.read).toHaveBeenCalledTimes(2);
});

it('keeps a newer delivery event when the reconnect snapshot finishes late', async () => {
  let resolve!: (value: unknown) => void;
  harness.read.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const receive = vi.fn();
  const unsubscribe = ordersRepoSupabase.subscribe('order', receive);
  harness.status('SUBSCRIBED');
  harness.change({ new: { status: 'delivered' } });
  resolve({ data: { status: 'ready' } });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(receive.mock.calls).toEqual([[{ status: 'delivered' }]]);
  expect(harness.read).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it('reads only recognized recovery stages and surfaces a network failure', async () => {
  harness.rpc.mockResolvedValueOnce({ data: [{ stage: 'restaurant_confirmation' }] })
    .mockResolvedValueOnce({ data: [{ stage: 'kitchen_progress' }] })
    .mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ error: new Error('offline') });
  expect(await ordersRepoSupabase.getRecovery('order')).toBe('restaurant_confirmation');
  expect(await ordersRepoSupabase.getRecovery('order')).toBe('kitchen_progress');
  expect(await ordersRepoSupabase.getRecovery('order')).toBeNull();
  await expect(ordersRepoSupabase.getRecovery('order')).rejects.toThrow('offline');
  expect(harness.rpc).toHaveBeenCalledWith('get_my_order_recovery', { p_order_id: 'order' });
});

it('binds kitchen requests and customer decisions to their exact identities', async () => {
  const proposal = { id: 'p', order_id: 'o', status: 'pending' };
  harness.rpc.mockResolvedValueOnce({ data: { ...proposal, order_id: 'another' } })
    .mockResolvedValueOnce({ data: proposal })
    .mockResolvedValueOnce({ data: { ...proposal, id: 'earlier', status: 'approved' } })
    .mockResolvedValueOnce({ data: { ...proposal, status: 'approved' } });
  await expect(ordersRepoSupabase.itemRecovery('o')).rejects.toThrow('Unexpected kitchen request');
  expect(await ordersRepoSupabase.itemRecovery('o')).toEqual(proposal);
  await expect(ordersRepoSupabase.decideItemRecovery('p', 'approve')).rejects.toThrow('unconfirmed');
  expect(await ordersRepoSupabase.decideItemRecovery('p', 'approve')).toMatchObject({ id: 'p', status: 'approved' });
  expect(harness.rpc).toHaveBeenCalledWith('decide_order_item_recovery', { p_proposal_id: 'p', p_decision: 'approve' });
});
