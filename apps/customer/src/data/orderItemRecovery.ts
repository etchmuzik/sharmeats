import type { CartItemModifierChoice, ItemFlag, Order } from './types';

export type ItemDecision = 'approve' | 'cancel_order';
type ItemRecoveryStatus = 'pending' | 'approved' | 'cancelled' | 'expired';

export interface RecoveryLine {
  itemId: string;
  name: string;
  quantity: number;
  description?: string | null;
  flags?: ItemFlag[] | null;
  basePriceEgp?: number;
  lineTotalEgp?: number;
  modifierChoices?: (Pick<CartItemModifierChoice,'modifierName' | 'optionName'> & Partial<CartItemModifierChoice>)[];
  notes?: string | null;
}

export interface ItemRecovery {
  id: string;
  order_id: string;
  line_index: number;
  status: ItemRecoveryStatus;
  mode: 'replace' | 'cancel_reorder';
  original_line: RecoveryLine;
  replacement_line: RecoveryLine | null;
  order_total_egp: number;
  proposed_total_egp: number | null;
  expires_at: string;
  refund_status: 'not_needed' | 'review_required' | 'processing' | 'refunded';
}

export function allowedItemDecisions(proposal: ItemRecovery, now: number): ItemDecision[] {
  if (proposal.status !== 'pending' && proposal.status !== 'expired') return [];
  if (proposal.status === 'pending' && proposal.mode === 'replace' && proposal.replacement_line
      && Number.isFinite(proposal.proposed_total_egp) && proposal.order_total_egp === proposal.proposed_total_egp && Date.parse(proposal.expires_at) > now) {
    return ['approve', 'cancel_order'];
  }
  return ['cancel_order'];
}

type DecisionOrder = Pick<Order, 'id' | 'status' | 'totalEgp' | 'itemRecoveryId'> & {
  items: readonly RecoveryLine[];
};

interface ItemDecisionSource {
  get: (orderId: string) => Promise<DecisionOrder | null>;
  itemRecovery: (orderId: string) => Promise<ItemRecovery | null>;
  decideItemRecovery: (id: string, decision: ItemDecision) => Promise<ItemRecovery>;
}

function matchesRecipe(line: RecoveryLine, expected: RecoveryLine): boolean {
  if (line.itemId !== expected.itemId || line.name !== expected.name || line.quantity !== expected.quantity ||
      (line.notes ?? '') !== (expected.notes ?? '') || line.basePriceEgp !== expected.basePriceEgp ||
      line.lineTotalEgp !== expected.lineTotalEgp) return false;
  const actual = line.modifierChoices ?? [];
  const choices = expected.modifierChoices ?? [];
  return actual.length === choices.length && choices.every((choice, index) => {
    const current = actual[index];
    return current.modifierId === choice.modifierId && current.optionId === choice.optionId &&
      current.modifierName === choice.modifierName && current.optionName === choice.optionName &&
      (current.quantity ?? 1) === (choice.quantity ?? 1) && current.priceDeltaEgp === choice.priceDeltaEgp &&
      current.unitPriceDeltaEgp === choice.unitPriceDeltaEgp;
  });
}

export function receiptShowsItemDecision(order: DecisionOrder, decision: ItemRecovery): boolean {
  if (order.id !== decision.order_id || order.itemRecoveryId || order.totalEgp !== decision.order_total_egp) return false;
  if (decision.status === 'cancelled') return order.status === 'cancelled';
  const line = order.items[decision.line_index];
  return decision.status === 'approved' && !!line && !!decision.replacement_line && matchesRecipe(line, decision.replacement_line);
}

/** A cancellation covers the whole order. A fresh cart may reuse only the
 * other receipt lines, including unaffected recipes of the very same dish. */
export function remainingOrderItems<T extends RecoveryLine>(order: {
  id: string; status: Order['status']; itemRecoveryId?: string | null; items: readonly T[];
}, proposal: ItemRecovery): T[] {
  if (order.status !== 'cancelled' || proposal.status !== 'cancelled' || order.itemRecoveryId ||
      order.id !== proposal.order_id || !Number.isInteger(proposal.line_index)) return [];
  const affected = order.items[proposal.line_index];
  if (!affected || !matchesRecipe(affected, proposal.original_line)) return [];
  return order.items.filter((_, index) => index !== proposal.line_index);
}

/** A proposal read and its order can straddle a transaction. Only expose
 * a decision when both snapshots describe the same kitchen request. */
export async function readCurrentItemRecovery(source: ItemDecisionSource, orderId: string): Promise<ItemRecovery | null> {
  const proposal = await source.itemRecovery(orderId);
  if (!proposal) return null;
  if (!proposal.id || proposal.order_id !== orderId) throw new Error('Unexpected kitchen request');
  const order = await source.get(orderId);
  if (!order || order.id !== orderId || order.totalEgp !== proposal.order_total_egp) {
    throw new Error('Kitchen order unavailable');
  }
  if (proposal.status === 'cancelled') {
    if (order.status !== 'cancelled' || order.itemRecoveryId) throw new Error('Cancellation unconfirmed');
    return proposal;
  }
  const approved = proposal.status === 'approved';
  const line = order.items[proposal.line_index];
  const expected = approved ? proposal.replacement_line : proposal.original_line;
  if (!expected?.itemId || !line || !matchesRecipe(line, expected)) throw new Error('Kitchen order line changed');
  if (approved) {
    if (order.itemRecoveryId) throw new Error('Kitchen approval unconfirmed');
  } else if (order.itemRecoveryId !== proposal.id || (order.status !== 'accepted' && order.status !== 'preparing')) {
    throw new Error('Kitchen order changed');
  }
  return proposal;
}

/** A single explicit choice can produce at most one write. Even a successful
 * transport response is checked against the original order and its latest proposal. */
export async function confirmItemDecision(source: ItemDecisionSource, orderId: string, proposalId: string, decision: ItemDecision,
  isCurrent: () => boolean, now: () => number = Date.now): Promise<{ proposal: ItemRecovery | null; confirmed: boolean; attempted: boolean }> {
  const recordedStatus = decision === 'approve' ? 'approved' : 'cancelled';
  const before = await readCurrentItemRecovery(source, orderId);
  if (!isCurrent()) return { proposal: null, confirmed: false, attempted: false };
  if (!before || before.id !== proposalId || !allowedItemDecisions(before, now()).includes(decision)) {
    return { proposal: before, confirmed: before?.id === proposalId && before.status === recordedStatus, attempted: false };
  }
  try {
    await source.decideItemRecovery(proposalId, decision);
  } catch {
    // A committed decision can lose its HTTP response.
  }
  if (!isCurrent()) return { proposal: null, confirmed: false, attempted: true };
  const after = await readCurrentItemRecovery(source, orderId);
  return { proposal: after, confirmed: after?.id === proposalId && after.status === recordedStatus, attempted: true };
}
