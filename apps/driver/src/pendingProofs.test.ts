import { afterEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ list: vi.fn(), remove: vi.fn(), submit: vi.fn(), auth: vi.fn(), rows: vi.fn() }));
vi.mock('./pendingProofStorage', () => ({ listPendingProofs: mocks.list, removePendingProof: mocks.remove }));
vi.mock('./proofOfDelivery', () => ({ recordProof: mocks.submit }));
vi.mock('./supabase', () => ({ getSupabase: () => {
  const q = { select: () => q, eq: () => q, in: mocks.rows };
  return { auth: { getUser: mocks.auth }, from: () => q };
} }));
import { flushPendingProofs } from './pendingProofs';

afterEach(() => vi.resetAllMocks());
it('settles only delivered captures still assigned to the signed-in driver and keeps failed photos available', async () => {
  const pending = ['reassigned','in-transit','offline','confirmed'].map((orderId,index) => ({
    orderId, uri: 'fixture', mime: 'image/jpeg', size: 10, capturedAt: index + 1,
  }));
  mocks.list.mockResolvedValue(pending);
  mocks.auth.mockResolvedValue({ data: { user: { id: 'driver' } } });
  mocks.rows.mockResolvedValue({data: pending.map(p => ({ order_id: p.orderId, driver_id: 'vehicle',
    orders: { status: p.orderId==='in-transit' ? 'out_for_delivery' : 'delivered',
      assigned_driver_id: p.orderId==='reassigned' ? 'other' : 'vehicle' } }))});
  mocks.submit.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('receipt');
  const first = flushPendingProofs('driver');
  expect(flushPendingProofs('driver')).toBe(first);
  await expect(first).rejects.toThrow('awaits confirmation');
  expect(mocks.submit.mock.calls.map(args => args[0])).toEqual(['offline','confirmed']);
  expect(mocks.remove.mock.calls).toEqual([['driver','confirmed',4]]);
});
it('does not upload if account switching finishes during recovery', async () => {
  mocks.list.mockResolvedValue([{orderId:'order'}]);
  mocks.auth.mockResolvedValue({data:{user:{id:'replacement'}}});
  await flushPendingProofs('old-driver');
  expect(mocks.rows).not.toHaveBeenCalled();
  expect(mocks.submit).not.toHaveBeenCalled();
});
