import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// An additional synthetic order on the already authenticated disposable stack.
// Exercise the kitchen/customer protocol once for an actual replacement, then
// again for a pricier suggestion that requires a fresh checkout.
export async function checkItemRecovery({ rpc, one, fixture }) {
  const who = 'customer_en';
  const venue = fixture(1);
  const address = fixture(7);
  const original = fixture(21);
  const alternative = fixture(22);
  const pricier = fixture(23);
  const getOrder = (role, id) => one(role, 'orders', { id: 'eq.' + id, select: 'id,status,total_egp,items,payment_status' });
  const [quote] = await rpc(who, 'quote_checkout', { p_restaurant_id: venue, p_address_id: address, p_subtotal_egp: 100 });
  const [receipt] = await rpc(who, 'place_order', {
    p_restaurant_id: venue, p_address_id: address, p_cart: [{ item_id: original, quantity: 1,
      modifier_option_ids: [], expected_base_price_egp: 100, expected_item_name: 'Plain falafel' }],
    p_payment_method: 'cash_on_delivery', p_idempotency_key: randomUUID(),
    p_customer_phone: '+201000000000', p_expected_total_egp: quote.total_egp,
  });
  const id = receipt.id;
  const advance = status => rpc('cook', 'advance_order_status', { p_order_id: id, p_new_status: status, p_note: null });
  const propose = (replacement, line, previous = null) => rpc('cook', 'propose_order_item_recovery',
    { p_order_id: id, p_line_index: 0, p_expected_line: line, p_replacement_id: replacement, p_previous_id: previous });
  const decide = (proposal, decision) => rpc(who, 'decide_order_item_recovery', { p_proposal_id: proposal, p_decision: decision });
  await advance('accepted');
  const [originalLine] = (await getOrder('cook', id)).items;
  const first = await propose(alternative, originalLine);
  assert.equal(first.mode, 'replace');
  assert.equal(first.proposed_total_egp, quote.total_egp);
  assert.equal((await propose(alternative, originalLine)).id, first.id);
  const waiting = await rpc(who, 'get_order_item_recovery', { p_order_id: id });
  assert.equal(waiting.status, 'pending');
  assert.equal(waiting.replacement_line.name, 'Plain foul');
  assert.deepEqual((await getOrder(who, id)).items, [originalLine]);
  await assert.rejects(advance('preparing'), /CUSTOMER_ITEM_DECISION_PENDING/);

  const approved = await decide(first.id, 'approve');
  assert.equal(approved.status, 'approved');
  assert.equal((await decide(first.id, 'approve')).id, first.id);
  const revised = await getOrder('cook', id);
  assert.equal(revised.items[0].itemId, alternative);
  assert.equal(revised.total_egp, quote.total_egp);
  assert.deepEqual((await getOrder(who, id)).items, revised.items);
  await advance('preparing');

  const second = await propose(pricier, revised.items[0], first.id);
  assert.equal(second.mode, 'cancel_reorder');
  assert.equal(second.proposed_total_egp, null);
  await assert.rejects(decide(second.id, 'approve'), /PROPOSAL_CHANGED/);
  assert.deepEqual((await getOrder(who, id)).items, revised.items);
  const cancelled = await decide(second.id, 'cancel_order');
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.refund_status, 'not_needed');
  assert.equal((await decide(second.id, 'cancel_order')).status, 'cancelled');
  assert.equal((await getOrder(who, id)).status, 'cancelled');
  console.log('PASS customer-approved replacement, kitchen hold, unchanged total and explicit cancellation');
  return { approvedReplacement: true, blockedKitchenAdvance: true, priceChangeRequiredReorder: true, finalState: 'cancelled' };
}
