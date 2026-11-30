import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Signed role RPCs only. The deadline and a recipient response may change who
// needs to act; the driver's confirmation and the physical handoff remain separate.
export async function checkHandoffContact({ kind, orderId, customer, rpc, advance, state, signIn }) {
  const actor = kind === 'restaurant_closed' ? 'cook' : customer;
  const stage = kind === 'restaurant_closed' ? 'ready' : 'out_for_delivery';
  const next = kind === 'restaurant_closed' ? 'picked_up' : 'delivered';
  const report = { p_order_id: orderId, p_kind: kind, p_request_id: randomUUID() };
  await rpc('driver_b', 'report_order_handoff_issue', report, true);
  await signIn('driver_b');
  const first = await rpc('driver_b', 'get_order_handoff_issue', { p_order_id: orderId });
  assert.equal(first.kind, kind);
  assert.equal(first.status, 'awaiting_response');
  assert.deepEqual(first.actions.sort(), ['contact_restored', 'still_blocked']);
  const retry = await rpc('driver_b', 'report_order_handoff_issue', report);
  assert.equal(retry.id, first.id);
  const held = await state(customer, orderId);
  assert.equal(held.status, stage);
  assert.equal(held.payment_status, 'pending');
  await assert.rejects(advance('driver_b', orderId, next), /HANDOFF_CONTACT_REQUIRED/);

  const recipient = await rpc(actor, 'get_order_handoff_issue', { p_order_id: orderId });
  assert.deepEqual(recipient.actions.sort(), ['available', 'need_help']);
  const help = kind === 'customer_unreachable' && customer === 'customer_ar';
  const action = help ? 'need_help' : 'available';
  const decision = { p_issue_id: first.id, p_action: action };
  const response = await rpc(actor, 'respond_order_handoff_issue', decision);
  assert.equal(response.response, action);
  assert.equal(response.status, help ? 'escalated' : 'contact_available');
  assert.equal((await rpc(actor, 'respond_order_handoff_issue', decision)).id, first.id);
  await assert.rejects(advance('driver_b', orderId, next), /HANDOFF_CONTACT_REQUIRED/);
  const assigned = await rpc('driver_b', 'get_order_handoff_issue', { p_order_id: orderId });
  assert.equal(assigned.response, action);
  assert.ok(assigned.actions.includes('contact_restored'));
  const resolved = await rpc('driver_b', 'respond_order_handoff_issue', { p_issue_id: first.id, p_action: 'contact_restored' });
  assert.equal(resolved.status, 'resolved');
  assert.deepEqual(resolved.actions, []);
  const after = await state(customer, orderId);
  assert.equal(after.status, stage);
  assert.equal(after.payment_status, 'pending');
  assert.equal(after.assigned_driver_id, held.assigned_driver_id);
  return { kind, response: action, status: resolved.status, heldStage: stage };
}
