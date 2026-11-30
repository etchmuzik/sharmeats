import { beforeEach, describe, expect, it, vi } from 'vitest';
import { advanceStatus } from './orders';

const mock = vi.hoisted(() => {
  const rpc = vi.fn();
  const maybeSingle = vi.fn();
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  return { rpc, from: vi.fn(() => ({ select })), eq, maybeSingle };
});
vi.mock('./supabase', () => ({ getSupabase: () => mock }));

const stale = { message: 'ILLEGAL_TRANSITION: preparing -> accepted', code: '23514' };
beforeEach(() => vi.clearAllMocks());

describe('restaurant acceptance acknowledgement', () => {
  it('uses the normal RPC result without a second read', async () => {
    mock.rpc.mockResolvedValueOnce({ error: null, status: 200 });
    await expect(advanceStatus('order-1', 'accepted')).resolves.toBe('accepted');
    expect(mock.from).not.toHaveBeenCalled();
  });

  it.each(['accepted', 'preparing', 'ready', 'picked_up', 'out_for_delivery', 'delivered'])(
    'returns the actual persisted %s status after a stale retry', async status => {
      mock.rpc.mockResolvedValueOnce({ error: stale, status: 400 });
      mock.maybeSingle.mockResolvedValueOnce({ data: { id: 'order-1', status }, error: null });
      await expect(advanceStatus('order-1', 'accepted')).resolves.toBe(status);
      expect(mock.eq).toHaveBeenCalledWith('id', 'order-1');
      expect(mock.rpc).toHaveBeenCalledTimes(1);
    },
  );

  it('confirms acceptance after a lost network response', async () => {
    mock.rpc.mockRejectedValueOnce(new TypeError('Network request failed'));
    mock.maybeSingle.mockResolvedValueOnce({ data: { id: 'order-1', status: 'accepted' }, error: null });
    await expect(advanceStatus('order-1', 'accepted')).resolves.toBe('accepted');
  });

  it.each(['placed', 'cancelled', 'rejected', null])(
    'preserves the unsuccessful write when the persisted status is %s', async status => {
      mock.rpc.mockResolvedValueOnce({ error: stale, status: 400 });
      mock.maybeSingle.mockResolvedValueOnce({ data: status ? { status } : null, error: null });
      await expect(advanceStatus('order-1', 'accepted')).rejects.toBe(stale);
    },
  );

  it('preserves the original error if confirmation is also unavailable', async () => {
    mock.rpc.mockResolvedValueOnce({ error: stale, status: 400 });
    mock.maybeSingle.mockRejectedValueOnce(new Error('Offline'));
    await expect(advanceStatus('order-1', 'accepted')).rejects.toBe(stale);
  });

  it.each(['NOT_AUTHORIZED', 'CARD_NOT_PAID: cannot advance an unpaid card order'])(
    'preserves the definitive %s error without a recovery read', async message => {
      const error = { message, code: '23514' };
      mock.rpc.mockResolvedValueOnce({ error, status: 400 });
      await expect(advanceStatus('order-1', 'accepted')).rejects.toBe(error);
      expect(mock.from).not.toHaveBeenCalled();
    },
  );
  it('does not claim a failed preparation was accepted', async () => {
    mock.rpc.mockResolvedValueOnce({ error: stale, status: 400 });
    await expect(advanceStatus('order-1', 'preparing')).rejects.toBe(stale);
    expect(mock.from).not.toHaveBeenCalled();
  });
});
