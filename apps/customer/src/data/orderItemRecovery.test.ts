import { expect, it } from 'vitest';
import { allowedItemDecisions, type ItemRecovery } from './orderItemRecovery';

const now = Date.parse('2026-11-30T09:00:00Z');
const line = { quantity: 1, name: 'Falafel', modifierChoices: [] };
const proposal: ItemRecovery = { id: 'prop', order_id: 'order', status: 'pending', mode: 'replace',
  original_line: line, replacement_line: { ...line, name: 'Foul' }, order_total_egp: 68, proposed_total_egp: 68,
  expires_at: new Date(now + 60_000).toISOString(), refund_status: 'not_needed' };

it('offers approval only for an unexpired proposal with an exact replacement and a quoted total', () => {
  expect(allowedItemDecisions(proposal, now)).toEqual(['approve', 'cancel_order']);
  expect(allowedItemDecisions({ ...proposal, proposed_total_egp: null }, now)).toEqual(['cancel_order']);
  expect(allowedItemDecisions({ ...proposal, replacement_line: null }, now)).toEqual(['cancel_order']);
  expect(allowedItemDecisions({ ...proposal, mode: 'cancel_reorder' }, now)).toEqual(['cancel_order']);
  expect(allowedItemDecisions(proposal, now + 60_000)).toEqual(['cancel_order']);
  expect(allowedItemDecisions({ ...proposal, status: 'expired' }, now)).toEqual(['cancel_order']);
});

it('never offers another decision once the customer has approved or cancelled', () => {
  for (const status of ['approved','cancelled'] as const) {
    expect(allowedItemDecisions({ ...proposal, status }, now)).toEqual([]);
  }
});
