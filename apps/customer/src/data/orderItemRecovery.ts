import type { ItemFlag } from './types';

export type ItemDecision = 'approve' | 'cancel_order';
type ItemRecoveryStatus = 'pending' | 'approved' | 'cancelled' | 'expired';

export interface RecoveryLine {
  name: string;
  quantity: number;
  description?: string | null;
  flags?: ItemFlag[] | null;
  modifierChoices: { modifierName: string; optionName: string }[];
  notes?: string | null;
}

export interface ItemRecovery {
  id: string;
  order_id: string;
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
      && Number.isFinite(proposal.proposed_total_egp) && Date.parse(proposal.expires_at) > now) {
    return ['approve', 'cancel_order'];
  }
  return ['cancel_order'];
}
