import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({ read: vi.fn(), remove: vi.fn(), rpc: vi.fn(),
  status: (_status: string) => {}, change: (_payload: { new: unknown }) => {},
  system: (_event: { extension: string; status: string }) => {},
  channel: vi.fn(), setAuth: vi.fn(async () => undefined),
}));
vi.mock('./client', () => ({ getSupabase: () => ({
  getChannels: () => [], removeChannel: harness.remove, rpc: harness.rpc,
  realtime: { setAuth: harness.setAuth },
  channel: harness.channel,
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: harness.read }) }) }),
}) }));
vi.mock('./mappers', async (load) => ({ ...await load<typeof import('./mappers')>(), rowToOrder: (row: unknown) => row }));
import { ordersRepoSupabase } from './orders';

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  harness.read.mockReset();
  harness.channel.mockImplementation(() => {
    const channel = {
      on: (kind: string, _filter: unknown, cb: never) => {
        if (kind === 'system') harness.system = cb; else harness.change = cb;
        return channel;
      },
      subscribe: (status: typeof harness.status) => { harness.status = status; return channel; },
    };
    return channel;
  });
});
afterEach(() => vi.useRealTimers());

it('recovers through reads when push and the status socket are unavailable, then stops after unsubscribe', async () => {
  harness.read.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ data: { status: 'ready' } });
  const receive = vi.fn(), sync = vi.fn();
  const unsubscribe = ordersRepoSupabase.subscribe('order', receive, 'tracking', sync);
  await vi.advanceTimersByTimeAsync(0);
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
  harness.read.mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValue({ data: { status: 'delivered' } });
  const receive = vi.fn();
  const unsubscribe = ordersRepoSupabase.subscribe('order', receive);
  await vi.advanceTimersByTimeAsync(0);
  harness.status('SUBSCRIBED');
  harness.system({ extension: 'postgres_changes', status: 'ok' });
  harness.change({ new: { status: 'delivered' } });
  resolve({ data: { status: 'ready' } });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(receive.mock.calls).toEqual([[{ status: 'delivered' }], [{ status: 'delivered' }]]);
  expect(harness.read).toHaveBeenCalledTimes(2); // once more, now that changes flow
  unsubscribe();
});

it('on a cold start, joins only once the saved sign-in is attached', async () => {
  let attached!: () => void;
  harness.setAuth.mockImplementationOnce(() => new Promise<undefined>(done => { attached = () => done(undefined); }));
  const unsubscribe = ordersRepoSupabase.subscribe('order', vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(harness.channel).not.toHaveBeenCalled();
  attached();
  await vi.advanceTimersByTimeAsync(0);
  expect(harness.channel).toHaveBeenCalledTimes(1);
  unsubscribe();
  expect(harness.remove).toHaveBeenCalledTimes(1);
});

it('reports polling after a join until database changes are confirmed', async () => {
  harness.read.mockResolvedValue({ data: { status: 'preparing' } });
  const sync = vi.fn();
  const unsubscribe = ordersRepoSupabase.subscribe('order', vi.fn(), 'tracking', sync);
  await vi.advanceTimersByTimeAsync(0);
  harness.status('SUBSCRIBED');
  await vi.advanceTimersByTimeAsync(0);
  expect(sync).toHaveBeenLastCalledWith('polling');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(harness.read).toHaveBeenCalledTimes(2);
  expect(sync).not.toHaveBeenCalledWith('live');
  unsubscribe();
});

it('reports live when database changes recover without another join', async () => {
  harness.read.mockResolvedValue({ data: { status: 'ready' } });
  const sync = vi.fn();
  const unsubscribe = ordersRepoSupabase.subscribe('order', vi.fn(), 'tracking', sync);
  await vi.advanceTimersByTimeAsync(0);
  harness.status('SUBSCRIBED');
  harness.system({ extension: 'postgres_changes', status: 'error' });
  await vi.advanceTimersByTimeAsync(0);
  expect(sync).toHaveBeenLastCalledWith('polling');
  harness.system({ extension: 'postgres_changes', status: 'ok' });
  await vi.advanceTimersByTimeAsync(0);
  expect(sync).toHaveBeenLastCalledWith('live');
  const reads = harness.read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(harness.read).toHaveBeenCalledTimes(reads);
  unsubscribe();
});

it('keeps polling while a joined channel is refused changes, and stops once they flow', async () => {
  harness.read.mockResolvedValue({ data: { status: 'preparing' } });
  const receive = vi.fn(), sync = vi.fn();
  const unsubscribe = ordersRepoSupabase.subscribe('order', receive, 'tracking', sync);
  await vi.advanceTimersByTimeAsync(0);
  harness.status('SUBSCRIBED');
  await vi.advanceTimersByTimeAsync(0);
  harness.system({ extension: 'postgres_changes', status: 'error' });
  await vi.advanceTimersByTimeAsync(0);
  expect(sync).toHaveBeenLastCalledWith('polling');
  harness.read.mockResolvedValue({ data: { status: 'ready' } });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(receive).toHaveBeenLastCalledWith({ status: 'ready' });

  // Reconnected: joined again, and this time the changes flow.
  harness.status('SUBSCRIBED');
  harness.system({ extension: 'postgres_changes', status: 'ok' });
  await vi.advanceTimersByTimeAsync(0);
  expect(sync).toHaveBeenLastCalledWith('live');
  const reads = harness.read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(harness.read).toHaveBeenCalledTimes(reads);
  unsubscribe();
});

it('reads again after a reconnect, for a change made while the phone was offline', async () => {
  harness.read.mockResolvedValue({ data: { status: 'preparing' } });
  const receive = vi.fn(), sync = vi.fn();
  const unsubscribe = ordersRepoSupabase.subscribe('order', receive, 'tracking', sync);
  await vi.advanceTimersByTimeAsync(0);
  harness.status('SUBSCRIBED');
  harness.system({ extension: 'postgres_changes', status: 'ok' });
  await vi.advanceTimersByTimeAsync(0);
  harness.read.mockRejectedValueOnce(new Error('offline'));
  harness.status('CHANNEL_ERROR');
  await vi.advanceTimersByTimeAsync(0);
  expect(sync).toHaveBeenLastCalledWith('offline');
  harness.read.mockResolvedValue({ data: { status: 'delivered' } });
  harness.status('SUBSCRIBED');
  harness.system({ extension: 'postgres_changes', status: 'ok' });
  await vi.advanceTimersByTimeAsync(0);
  expect(receive).toHaveBeenLastCalledWith({ status: 'delivered' });
  expect(sync).toHaveBeenLastCalledWith('live');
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
