import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { readOffer, sendOffer, type DispatchAttempt } from './dispatchOffer';

const attempt: DispatchAttempt = { operatorId: 'operator', requestId: 'request-1', orderId: 'order', shortCode: 'SE-1', driverId: 'rider', previousOfferId: null };
const receipt = { request_id: attempt.requestId, order_id: attempt.orderId, driver_id: attempt.driverId, assignment_id: 'original', status: 'offered' };
function mock() {
  const rpc = vi.fn();
  return { rpc, client: { rpc } as unknown as SupabaseClient };
}

describe('recovering an operator offer', () => {
  it('recovers a committed offer even if the driver has already declined', async () => {
    const { rpc, client } = mock();
    rpc.mockRejectedValueOnce(new Error('connection closed')).mockResolvedValueOnce({ data: [{ ...receipt, status: 'rejected' }] });
    expect(await sendOffer(client, attempt)).toEqual({ kind: 'receipt', status: 'rejected' });
    expect(rpc.mock.calls.map(c => c[0])).toEqual(['dispatch_offer_driver_once', 'get_dispatch_offer_receipt']);
  });
  it('only reads when the server already has the original receipt or its read fails', async () => {
    const { rpc, client } = mock();
    rpc.mockResolvedValueOnce({ data: [{ ...receipt, status: 'expired' }] }).mockResolvedValueOnce({ data: null, error: { code: 'offline' } });
    expect(await sendOffer(client, attempt, true)).toEqual({ kind: 'receipt', status: 'expired' });
    expect(await sendOffer(client, attempt, true)).toEqual({ kind: 'unknown' });
    expect(rpc.mock.calls.every(c => c[0] === 'get_dispatch_offer_receipt')).toBe(true);
  });
  it('sends only the original identifiers when explicitly retried after a successful empty read', async () => {
    const { rpc, client } = mock();
    const withPredecessor = { ...attempt, previousOfferId: 'old' };
    rpc.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [receipt] });
    expect(await sendOffer(client, withPredecessor, true)).toEqual({ kind: 'receipt', status: 'offered' });
    expect(rpc.mock.calls[1]).toEqual(['dispatch_offer_driver_once', {
      p_request_id: attempt.requestId, p_order_id: attempt.orderId, p_driver_id: attempt.driverId, p_previous_offer_id: 'old',
    }]);
  });
  it('surfaces a definitive refusal only after a successful empty read', async () => {
    const { rpc, client } = mock();
    const error = { code: '23514', message: 'SCHEDULED_DISPATCH_NOT_DUE' };
    rpc.mockResolvedValueOnce({ error }).mockResolvedValueOnce({ data: [] });
    expect(await sendOffer(client, attempt)).toEqual({ kind: 'denied', error });
    rpc.mockResolvedValueOnce({ error }).mockRejectedValueOnce(new Error('offline'));
    expect(await sendOffer(client, attempt)).toEqual({ kind: 'unknown' });
  });
  it('leaves a mismatched or incomplete receipt unresolved', async () => {
    const { rpc, client } = mock();
    for (const row of [{ ...receipt, driver_id: 'different' }, { ...receipt, order_id: 'different' }, { ...receipt, assignment_id: null }]) {
      rpc.mockResolvedValueOnce({ data: [row] });
      expect(await readOffer(client, attempt)).toEqual({ kind: 'unknown' });
    }
  });
});
