import { beforeEach, expect, it, vi } from 'vitest';
import { ordersRepoSupabase } from './orders';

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
