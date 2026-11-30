import { beforeEach, expect, it, vi } from 'vitest';
import { fetchJob, getOffers, getEarnings, getMyDriver, getUnsettledDeliveries } from './jobs';
import { getSupabase } from './supabase';

vi.mock('./supabase', () => ({ getSupabase: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

function fixture(data: unknown, response: { data: unknown; error: unknown } = { data: null, error: null }) {
  const q = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(),
    gt: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(async () => ({ data, error: null })),
    then: (resolve: (row: unknown) => void) => resolve({ data, error: null }),
  };
  const client = { from: vi.fn(() => q), rpc: vi.fn(async () => response) };
  vi.mocked(getSupabase).mockReturnValue(client as unknown as ReturnType<typeof getSupabase>);
  return { client, q };
}

it('reads accepted work for this profile and clears an order now assigned to a different driver', async () => {
  const { q, client } = fixture({ driver_id: 'old', orders: { id: 'job', assigned_driver_id: 'new' } });
  expect(await fetchJob('job', 'profile')).toBeNull();
  expect(client.from).toHaveBeenCalledWith('order_assignments');
  expect(q.eq).toHaveBeenCalledWith('drivers.profile_id', 'profile');
  expect(q.in).toHaveBeenCalledWith('status', ['accepted', 'completed']);
});
it('recovers delivery details and cash settlement after a restart on the same driver', async () => {
  fixture({
    driver_id: 'me',
    orders: { id: 'job', assigned_driver_id: 'me', status: 'delivered', payment_status: 'pending' },
  });
  expect(await fetchJob('job', 'profile')).toMatchObject({
    id: 'job',
    status: 'delivered',
    payment_status: 'pending',
  });
  const { q } = fixture([{ id: 'job', short_code: '123', total_egp: 165 }]);
  expect(await getUnsettledDeliveries('me')).toHaveLength(1);
  expect(q.eq.mock.calls).toEqual([
    ['assigned_driver_id', 'me'],
    ['status', 'delivered'],
    ['payment_method', 'cash_on_delivery'],
    ['payment_status', 'pending'],
  ]);
});
it('shows earnings but never substitutes collections for the balance after a ledger read fails', async () => {
  fixture([{ total: 30, tip: 5, cod_collected: 900 }], { data: null, error: new Error('network') });
  expect(await getEarnings('me')).toEqual({ todayTotal: 30, todayCount: 1, todayTips: 5, codOwed: null });
});
it('treats a failed identity lookup as a recoverable error', async () => {
  vi.mocked(getSupabase).mockReturnValue({
    auth: { getUser: async () => ({ data: { user: null }, error: new Error('network') }) },
  } as unknown as ReturnType<typeof getSupabase>);
  await expect(getMyDriver()).rejects.toThrow('network');
});

it('shows offers only for non-terminal orders with no pending kitchen decision', async () => {
  const { q } = fixture([]);
  expect(await getOffers('driver')).toEqual([]);
  expect(q.select.mock.calls[0][0]).toContain('orders!inner(');
  expect(q.eq).toHaveBeenCalledWith('driver_id', 'driver');
  expect(q.is).toHaveBeenCalledWith('orders.item_recovery_id', null);
  expect(q.not).toHaveBeenCalledWith('orders.status', 'in', '(cancelled,rejected,delivered)');
});
