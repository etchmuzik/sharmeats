import { beforeEach, expect, it, vi } from 'vitest';
import { canSubmitPreview, getItemRecovery, matchesSubmittedPreview, previewItemRecovery, recipeLabel, sendReviewedItemRecovery, type RecoveryPreview } from './itemRecovery';
import { nextKitchenStep, normalizeRestaurantOrder } from './orders';
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('./supabase', () => ({ getSupabase: () => ({ rpc }) }));

const plain = { itemId: 'pizza', name: 'Pizza', quantity: 2, basePriceEgp: 50, lineTotalEgp: 100 };
const special = { ...plain, quantity: 1, notes: 'Separate box', modifierChoices: [
  { modifierName: 'Remove', optionName: 'Onions' }, { modifierName: 'Extra', optionName: '2 × Cheese', quantity: 2 }] };
const order = normalizeRestaurantOrder({ id: 'ticket', status: 'preparing', items: [plain, special], total_egp: 150 });
const preview: RecoveryPreview = { order_id: 'ticket', line_index: 1, mode: 'cancel_reorder', reason: 'cancel_requested',
  order_total_egp: 150, original_line: special, replacement_id: null, replacement_line: null, previous_id: 'previous' };
const receipt = { id: 'new', order_id: 'ticket', line_index: 1, order_total_egp: 150, mode: 'cancel_reorder' as const, status: 'pending' as const,
  original_line: special, replacement_line: null, expires_at: '2026-11-30T07:20:00Z' };
beforeEach(() => rpc.mockReset());

it('labels two recipes of the same menu item separately including their groups and instructions', () => {
  expect(recipeLabel(plain, 0, 'en')).toBe('1. 2× Pizza');
  expect(recipeLabel(special, 1, 'ar')).toBe('٢. ١× Pizza · Remove: Onions · Extra: 2 × Cheese · Separate box');
});
it('previews the unaltered receipt including keys omitted on older tickets', async () => {
  const older: RecoveryPreview = { ...preview, line_index: 0, original_line: plain };
  rpc.mockResolvedValue({ data: older });
  expect(await previewItemRecovery(order, 0, null)).toEqual(older);
  expect(rpc).toHaveBeenCalledWith('preview_order_item_recovery', { p_order_id: order.id, p_line_index: 0, p_expected_line: plain, p_replacement_id: null });
});
it('requires an explicit cancellation or an eligible named replacement', () => {
  expect(canSubmitPreview(order, 1, null, 'previous', preview)).toBe(true);
  expect(canSubmitPreview(order, 1, undefined, 'previous', preview)).toBe(false);
  expect(canSubmitPreview(order, 1, 'other', 'previous', { ...preview, reason: 'different_price', replacement_id: 'other' })).toBe(false);
  expect(canSubmitPreview(order, 1, 'other', 'previous', { ...preview, reason: 'can_replace', mode: 'replace',
    replacement_id: 'other', replacement_line: { ...plain, itemId: 'other' } })).toBe(true);
  expect(canSubmitPreview(order, 0, null, 'previous', preview)).toBe(false);
  expect(canSubmitPreview(order, 1, null, 'stale', preview)).toBe(false);
  expect(canSubmitPreview({ ...order, status: 'ready' }, 1, null, 'previous', preview)).toBe(false);
});
it('reads back a dropped committed response without resending a request or losing its reviewed receipt', async () => {
  rpc.mockRejectedValueOnce(new Error('Disconnected after write')).mockResolvedValueOnce({ data: receipt });
  expect(await sendReviewedItemRecovery(order, preview)).toEqual(receipt);
  expect(rpc.mock.calls).toEqual([
    ['propose_reviewed_order_item_recovery', { p_order_id: order.id, p_expected_line: special, p_line_index: 1, p_replacement_id: null,
      p_previous_id: 'previous', p_expected_preview: preview }], ['get_order_item_recovery', { p_order_id: order.id }],
  ]);
  expect(nextKitchenStep({ ...order, item_recovery_id: receipt.id })).toBeUndefined();
});
it('refuses to attribute a different recipe, request, or recorded replacement to a failed send', async () => {
  for (const other of [{ ...receipt, line_index: 0 }, { ...receipt, original_line: plain }, { ...receipt, id: 'previous' }, { ...receipt, order_total_egp: 139 },
    { ...receipt, replacement_line: { ...plain, itemId: 'other' } }]) expect(matchesSubmittedPreview(other, preview)).toBe(false);
  rpc.mockResolvedValueOnce({ error: new Error('No response') }).mockResolvedValueOnce({ data: { ...receipt, line_index: 0 } });
  expect(await sendReviewedItemRecovery(order, preview)).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(2);
  rpc.mockResolvedValue({ data: { ...receipt, order_id: 'different' } });
  await expect(getItemRecovery(order.id)).rejects.toThrow('Unverified');
});
