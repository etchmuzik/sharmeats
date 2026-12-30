import { beforeEach, expect, it, vi } from 'vitest';
import { ordersRepoSupabase } from './orders';
import type { CreateOrderInput } from '../repositories/orders';
import { lookupCheckoutReceipt } from '../../lib/checkoutRecovery';

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), rpc: vi.fn(),
}));
vi.mock('./client', () => ({ getSupabase: () => ({ auth: { getUser: mocks.getUser }, from: mocks.from, rpc: mocks.rpc }) }));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'signed-customer' } }, error: null });
  mocks.from.mockReturnValue({ select: mocks.select });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ eq: mocks.eq, maybeSingle: mocks.maybeSingle });
});

const request: CreateOrderInput = {
  restaurantId: 'shop', restaurantName: 'Shop', items: [], address: { id: 'home', kind: 'street', label: 'Home' },
  payment: { kind: 'cash', label: 'Cash' }, deliveryFeeEgp: 30,
  expectedTotalEgp: 210, idempotencyKey: 'original-attempt',
};

it('routes a committed checkout using the RPC receipt even if the next connection would fail', async () => {
  mocks.rpc.mockResolvedValue({ data: [{ id: 'confirmed', total_egp: 210 }], error: null });
  mocks.from.mockImplementation(() => { throw new Error('connection lost after commit'); });
  await expect(ordersRepoSupabase.submitCheckout(request)).resolves.toEqual({ id: 'confirmed', totalEgp: 210 });
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  expect(mocks.rpc).toHaveBeenCalledWith('place_order', expect.objectContaining({
    p_idempotency_key: 'original-attempt', p_expected_total_egp: 210,
  }));
  expect(mocks.from).not.toHaveBeenCalled();
});

it('uses the original authoritative total on an idempotent replay, including a zero total', async () => {
  mocks.rpc.mockResolvedValue({ data: { id: 'prior', total_egp: 0 }, error: null });
  await expect(ordersRepoSupabase.submitCheckout(request)).resolves.toEqual({ id: 'prior', totalEgp: 0 });
});

it('does not turn a rejected, empty or ambiguous submission into a success', async () => {
  const closed = { message: 'MERCHANT_CLOSED' };
  mocks.rpc.mockResolvedValueOnce({ error: closed });
  await expect(ordersRepoSupabase.submitCheckout(request)).rejects.toBe(closed);
  for (const data of [null, [], [{ id: '', total_egp: 2 }], [{ id: 'one' }],
    [{ id: 'one', total_egp: 3 }, { id: 'two', total_egp: 3 }]]) {
    mocks.rpc.mockResolvedValueOnce({ data, error: null });
    await expect(ordersRepoSupabase.submitCheckout(request)).rejects.toThrow('Invalid place_order receipt');
  }
});

it('does not treat an incomplete receipt read as authority to resubmit', async () => {
  for (const data of [undefined, {}, { id: ' ' }, { id: 7 }]) {
    mocks.maybeSingle.mockResolvedValueOnce({ data, error: null });
    const receipt = await lookupCheckoutReceipt(() => ordersRepoSupabase.findCheckoutReceipt('original-attempt'));
    expect(receipt.status).toBe('unknown');
  }
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('unblocks a stalled lookup without reporting a missing order or retrying a write', async () => {
  vi.useFakeTimers();
  try {
    let finish!: (id: string | null) => void;
    const checking = lookupCheckoutReceipt(() => new Promise<string | null>(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await checking).toEqual({ status: 'unknown' });
    finish(null);
    expect(await checking).toEqual({ status: 'unknown' });
    expect(await lookupCheckoutReceipt(async () => 'confirmed')).toEqual({ status: 'found', id: 'confirmed' });
    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.rpc).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('recovers a committed receipt through a read scoped to the authenticated customer and original checkout token', async () => {
  mocks.maybeSingle.mockResolvedValue({ data: { id: 'committed-order' }, error: null });
  expect(await ordersRepoSupabase.findCheckoutReceipt('attempt')).toBe('committed-order');
  expect(mocks.from).toHaveBeenCalledWith('orders');
  expect(mocks.select).toHaveBeenCalledWith('id');
  expect(mocks.eq.mock.calls).toEqual([['user_id', 'signed-customer'], ['idempotency_key', 'attempt']]);
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('distinguishes an absent order from lost connectivity or unavailable authentication', async () => {
  mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ error: new Error('offline') });
  expect(await ordersRepoSupabase.findCheckoutReceipt('attempt')).toBeNull();
  await expect(ordersRepoSupabase.findCheckoutReceipt('attempt')).rejects.toThrow('offline');
  mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
  await expect(ordersRepoSupabase.findCheckoutReceipt('attempt')).rejects.toThrow();
  expect(mocks.from).toHaveBeenCalledTimes(2);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
