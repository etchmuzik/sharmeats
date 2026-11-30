import { expect, it, vi } from 'vitest';
import { submitDeliveryPhotoReview } from './deliveryPhotoReview';

it('reads the authoritative receipt once after an independently verified handoff loses its write response', async () => {
  const rpc = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce({
    data: { order_id: 'order', status: 'alternative_recorded', alternative_source: 'reception_confirmation', evidence_reference: 'RECEPTION-481' }, error: null,
  });
  expect(await submitDeliveryPhotoReview(rpc, 'order', 3, 'reception_confirmation', 'RECEPTION-481')).toBe('alternative_recorded');
  expect(rpc.mock.calls).toEqual([
    ['review_delivery_photo_exception', {p_order_id:'order',p_episode:3,p_source:'reception_confirmation',p_evidence_reference:'RECEPTION-481'}],
    ['get_ops_delivery_photo_review', {p_order_id:'order'}],
  ]);
});

it('keeps the case open when upload verification finds no matching receipt', async () => {
  const rpc = vi.fn().mockResolvedValueOnce({error:'PHOTO_STILL_MISSING'}).mockResolvedValueOnce({data:{order_id:'order',status:'awaiting_upload'}});
  expect(await submitDeliveryPhotoReview(rpc, 'order', 1, 'check_upload', '')).toBe('awaiting_upload');
  const wrong = vi.fn().mockResolvedValue({data:{order_id:'other',status:'photo_verified'}});
  await expect(submitDeliveryPhotoReview(wrong, 'order', 1, 'check_upload', '')).rejects.toThrow();
});

it('does not claim another operator’s conflicting confirmation after a lost response', async () => {
  const rpc = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce({
    data:{order_id:'order',status:'alternative_recorded',alternative_source:'customer_confirmation',evidence_reference:'CASE-1002'},
  });
  await expect(submitDeliveryPhotoReview(rpc, 'order', 2, 'reception_confirmation', 'DESK-1000')).rejects.toThrow();
});
