import { getSupabase } from './supabase';
import { kitchenChoices, type OrderItem, type RestaurantOrder } from './orders';

type Mode = 'replace' | 'cancel_reorder';
export type ItemRecoveryRequest = {
  id: string; order_id: string; line_index: number; status: 'pending' | 'approved' | 'expired' | 'cancelled' | 'superseded';
  mode: Mode; order_total_egp: number; original_line: OrderItem; replacement_line: OrderItem | null; expires_at: string;
};
export type RecoveryPreview = {
  order_id: string; line_index: number; mode: Mode;
  reason: 'can_replace' | 'cancel_requested' | 'different_price' | 'requires_new_checkout' | 'unavailable';
  order_total_egp: number; original_line: OrderItem; replacement_id: string | null; replacement_line: OrderItem | null; previous_id: string | null;
};

// PostgreSQL jsonb may return object fields in a different order. Array order,
// omitted fields and explicit nulls are all significant for a receipt recipe.
function sameSnapshot(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  return Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(key => Object.hasOwn(right, key) && sameSnapshot(left[key], right[key]));
}

export function recipeLabel(item: OrderItem, index: number, locale: 'ar' | 'en') {
  const number = new Intl.NumberFormat(locale === 'ar' ? 'ar-EG' : 'en-GB');
  return [number.format(index + 1) + '. ' + number.format(item.quantity) + '× ' + item.name, ...kitchenChoices(item), item.notes].filter(Boolean).join(' · ');
}

export async function getItemRecovery(orderId: string): Promise<ItemRecoveryRequest | null> {
  const { data, error } = await getSupabase().rpc('get_order_item_recovery', { p_order_id: orderId });
  if (error) throw error;
  if (data === null) return null;
  if (!data?.id || data.order_id !== orderId || !data.original_line || !Number.isInteger(data.line_index)) throw new Error('Unverified item decision');
  return data;
}

export async function previewItemRecovery(order: RestaurantOrder, index: number, replacement: string | null): Promise<RecoveryPreview> {
  const line = order.items[index];
  if (!line) throw new Error('Missing receipt line');
  const { data, error } = await getSupabase().rpc('preview_order_item_recovery', {
    p_order_id: order.id, p_line_index: index, p_expected_line: line, p_replacement_id: replacement,
  });
  if (error) throw error;
  if (!data || data.order_id !== order.id || data.line_index !== index || data.replacement_id !== replacement ||
    !sameSnapshot(data.original_line, line) || !['replace', 'cancel_reorder'].includes(data.mode) ||
    !Number.isFinite(data.order_total_egp) || data.order_total_egp !== order.total_egp ||
    !(data.previous_id === null || typeof data.previous_id === 'string')) throw new Error('Unverified item preview');
  return data;
}

export function canSubmitPreview(order: RestaurantOrder, line: number, replacement: string | null | undefined,
  previous: string | null, preview: RecoveryPreview | null): preview is RecoveryPreview {
  if (!preview || !['accepted', 'preparing'].includes(order.status) || preview.order_id !== order.id ||
    preview.line_index !== line || preview.replacement_id !== replacement || preview.previous_id !== previous ||
    preview.order_total_egp !== order.total_egp || !sameSnapshot(order.items[line], preview.original_line)) return false;
  return replacement === null ? preview.mode === 'cancel_reorder' && preview.reason === 'cancel_requested'
    : typeof replacement === 'string' && preview.mode === 'replace' && preview.reason === 'can_replace'
      && preview.replacement_line?.itemId === replacement;
}

export function matchesSubmittedPreview(current: ItemRecoveryRequest | null, preview: RecoveryPreview): current is ItemRecoveryRequest {
  return !!current && current.id !== preview.previous_id && current.order_id === preview.order_id && current.line_index === preview.line_index
    && current.mode === preview.mode && current.order_total_egp === preview.order_total_egp && sameSnapshot(current.original_line, preview.original_line)
    && sameSnapshot(current.replacement_line, preview.replacement_line);
}

export async function sendReviewedItemRecovery(order: RestaurantOrder, preview: RecoveryPreview): Promise<ItemRecoveryRequest | null> {
  if (!canSubmitPreview(order, preview.line_index, preview.replacement_id, preview.previous_id, preview)) throw new Error('Review this choice again');
  try {
    const { data, error } = await getSupabase().rpc('propose_reviewed_order_item_recovery', {
      p_order_id: order.id, p_line_index: preview.line_index, p_expected_line: order.items[preview.line_index],
      p_replacement_id: preview.replacement_id, p_previous_id: preview.previous_id, p_expected_preview: preview,
    });
    if (!error && matchesSubmittedPreview(data, preview)) return data;
  } catch { /* A response can disappear after commit. Reconcile the exact order below. */ }
  const current = await getItemRecovery(order.id);
  return matchesSubmittedPreview(current, preview) ? current : null;
}
