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

it.each(['error response', 'lost connection'])('settles other batches after an assignment read fails with %s', async failure => {
  const pending = Array.from({ length: 85 }, (_, i) => ({
    orderId: 'order-' + i, uri: 'fixture', capturedAt: i + 1, mime: 'image/jpeg', size: 10,
  }));
  mocks.list.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending.slice(40, 80));
  mocks.auth.mockResolvedValue({ data: { user: { id: 'driver' } } });
  let failMiddle = true;
  mocks.rows.mockImplementation(async (_column, ids: string[]) => {
    if (ids[0] === 'order-40' && failMiddle) {
      failMiddle = false;
      if (failure === 'lost connection') throw new Error('connection lost');
      return { error: new Error('temporarily unavailable') };
    }
    return { data: ids.map(id => ({ order_id: id, driver_id: 'vehicle',
      orders: { status: 'delivered', assigned_driver_id: 'vehicle' } })) };
  });
  await expect(flushPendingProofs('driver')).rejects.toThrow('awaits confirmation');
  expect(mocks.rows.mock.calls.map(([, ids]) => ids.length)).toEqual([40, 40, 5]);
  const settled = [...pending.slice(0, 40), ...pending.slice(80)];
  expect(mocks.remove.mock.calls).toEqual(settled.map(p => ['driver', p.orderId, p.capturedAt]));
  await flushPendingProofs('driver');
  expect(mocks.submit).toHaveBeenCalledTimes(pending.length);
  expect(new Set(mocks.submit.mock.calls.map(([id]) => id)).size).toBe(pending.length);
});
