import { afterEach, expect, it, vi } from 'vitest';
const client = vi.hoisted(() => ({ auth: { getUser: vi.fn() }, rpc: vi.fn(), upload: vi.fn() }));
vi.mock('./supabase', () => ({ getSupabase: () => ({ ...client, storage: { from: () => ({ upload: client.upload }) } }) }));
import { recordProof } from './proofOfDelivery';

const mustUpload = { error: { code: '23514', message: 'PROOF_UPLOAD_REQUIRED' } };
function signIn() {
  client.auth.getUser.mockResolvedValue({ data: { user: { id: 'rider' } } });
}
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });
it('reads back a completed handoff without loading or sending its local bytes again', async () => {
  signIn();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  client.rpc.mockResolvedValueOnce({ data: 'existing-receipt' });
  await expect(recordProof('order', 'file:///private/capture', 42, 'image/jpeg', 3, 'rider')).resolves.toBe('existing-receipt');
  expect(client.rpc).toHaveBeenCalledWith('confirm_uploaded_delivery_proof', { p_order_id: 'order', p_storage_path: 'rider/order-42.jpg' });
  expect(fetch).not.toHaveBeenCalled();
  expect(client.upload).not.toHaveBeenCalled();
});
it('recovers an upload whose acknowledgment was lost, using the original capture timestamp', async () => {
  signIn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['img'], { type: 'image/jpeg' }) }));
  client.rpc.mockResolvedValueOnce(mustUpload).mockResolvedValueOnce({ data: 'receipt' });
  client.upload.mockResolvedValueOnce({ error: new Error('connection interrupted') });
  await expect(recordProof('order', 'file:///private/capture', 42, 'image/jpeg', 3, 'rider')).resolves.toBe('receipt');
  expect(client.upload).toHaveBeenCalledTimes(1);
  expect(client.upload.mock.calls[0][0]).toBe('rider/order-42.jpg');
  expect(client.rpc.mock.calls[0]).toEqual(client.rpc.mock.calls[1]);
});
it('keeps an unconfirmed upload retryable and never sends a prior driver’s photo from another session', async () => {
  signIn();
  await expect(recordProof('order', 'file:///private/capture', 42, 'image/jpeg', 3, 'other')).rejects.toThrow('session changed');
  expect(client.rpc).not.toHaveBeenCalled();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['img']) }));
  client.rpc.mockResolvedValue(mustUpload);
  client.upload.mockResolvedValue({ error: new Error('offline') });
  await expect(recordProof('order', 'file:///private/capture', 42, 'image/jpeg', 3, 'rider')).rejects.toThrow('offline');
});
