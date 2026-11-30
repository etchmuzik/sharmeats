import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  const getOrder = (role, id) => one(role, 'orders', { id: 'eq.' + id, select: 'id,status,total_egp,items,payment_status,item_recovery_id' });
  const [quote] = await rpc(who, 'quote_checkout', { p_restaurant_id: venue, p_address_id: address, p_subtotal_egp: 400 });
  const plain = { item_id: original, quantity: 1, modifier_option_ids: [],
    expected_base_price_egp: 100, expected_item_name: 'Plain falafel' };
  const [receipt] = await rpc(who, 'place_order', {
    p_restaurant_id: venue, p_address_id: address, p_cart: [plain, plain, { ...plain, quantity: 2, notes: 'Sauce separately' }],
    p_payment_method: 'cash_on_delivery', p_idempotency_key: randomUUID(),
    p_customer_phone: '+201000000000', p_expected_total_egp: quote.total_egp,
  });
  const id = receipt.id;
  assert.match(id, /^[0-9a-f-]{36}$/);
  // The normalized kitchen ledger is private in the standard fixture. Reconcile
  // its row identity locally; every commercial action below uses a real role's API.
  const audit = query => execFileSync('psql', [
    'postgresql://postgres:postgres@127.0.0.1:54322/postgres','-XAtq','-v','ON_ERROR_STOP=1','-v','ticket='+id,'-f','-',
  ], { encoding:'utf8', input:query }).trim();
  const normalized = () => JSON.parse(audit(`select json_agg(json_build_object('id',id,'position',receipt_line_index,'item',catalog_item_id,
    'quantity',quantity,'total',line_total,'notes',notes) order by receipt_line_index)
    from public.order_items where order_id=:'ticket'::uuid;`));
  const before = normalized();
  assert.deepEqual(before.map(row => [row.position,row.item,row.quantity,row.total,row.notes]), [
    [0,original,1,100,null],[1,original,1,100,null],[2,original,2,200,'Sauce separately'],
  ]);
  const advance = status => rpc('cook', 'advance_order_status', { p_order_id: id, p_new_status: status, p_note: null });
  const propose = (replacement, line, previous = null) => rpc('cook', 'propose_order_item_recovery',
    { p_order_id: id, p_line_index: 1, p_expected_line: line, p_replacement_id: replacement, p_previous_id: previous });
  const decide = (proposal, decision) => rpc(who, 'decide_order_item_recovery', { p_proposal_id: proposal, p_decision: decision });
  await advance('accepted');
  const originalLines = (await getOrder('cook', id)).items;
  const originalLine = originalLines[1];
  assert.deepEqual(originalLines[0], originalLine);
  const previewArgs = replacement => ({p_order_id:id,p_line_index:1,p_expected_line:originalLine,p_replacement_id:replacement});
  const quoteProposal = replacement => rpc('cook','preview_order_item_recovery',previewArgs(replacement));
  const sendReviewed = (replacement, checked) => rpc('cook','propose_reviewed_order_item_recovery',{
    ...previewArgs(replacement),p_previous_id:null,p_expected_preview:checked,
  });
  const expensive = await quoteProposal(pricier);
  assert.equal(expensive.reason,'different_price');
  await assert.rejects(sendReviewed(pricier,expensive), /RECOVERY_PREVIEW_CHANGED/);
  assert.equal((await getOrder(who,id)).item_recovery_id,null);
  assert.equal(audit("select count(*) from private.order_item_recoveries where order_id=:'ticket'::uuid;"),'0');
  const reviewed = await quoteProposal(alternative);
  assert.equal(reviewed.reason,'can_replace');
  assert.deepEqual(reviewed.original_line,originalLine);
  const first = await sendReviewed(alternative,reviewed);
  assert.equal(first.mode, 'replace');
  assert.equal(first.proposed_total_egp, quote.total_egp);
  assert.equal((await sendReviewed(alternative,reviewed)).id,first.id);
  assert.equal((await propose(alternative, originalLine)).id, first.id);
  const waiting = await rpc(who, 'get_order_item_recovery', { p_order_id: id });
  assert.equal(waiting.status, 'pending');
  assert.equal(audit("select private.dispatch_recovery_since(o) is null from public.orders o where o.id=:'ticket'::uuid;"), 't');
  assert.ok((await rpc(who,'get_my_order_recovery',{ p_order_id:id })).every(row => row.stage !== 'driver_assignment'));
  assert.equal(waiting.replacement_line.name, 'Plain foul');
  assert.deepEqual((await getOrder(who, id)).items, originalLines);
  await assert.rejects(advance('preparing'), /CUSTOMER_ITEM_DECISION_PENDING/);

  const approved = await decide(first.id, 'approve');
  assert.equal(approved.status, 'approved');
  assert.equal(audit(`select private.dispatch_recovery_since(o)=p.decided_at from public.orders o
    join private.order_item_recoveries p on p.order_id=o.id and p.status='approved' where o.id=:'ticket'::uuid;`), 't');
  assert.equal((await decide(first.id, 'approve')).id, first.id);
  const revised = await getOrder('cook', id);
  assert.equal(revised.items[1].itemId, alternative);
  assert.deepEqual(revised.items[0], originalLines[0]);
  assert.deepEqual(revised.items[2], originalLines[2]);
  assert.deepEqual(normalized(), [before[0], { ...before[1], item:alternative }, before[2]]);
  assert.equal(revised.total_egp, quote.total_egp);
  assert.deepEqual((await getOrder(who, id)).items, revised.items);
  await advance('preparing');

  const second = await propose(pricier, revised.items[1], first.id);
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
  return { ineligiblePreviewCreatedNoRequest:true, reviewedReplacementReplayed:true, dispatchClockPausedAndRestarted:true, exactDuplicateLineIndex:1, normalizedRows:3, chargedSubtotalEgp:400, approvedReplacement: true, blockedKitchenAdvance: true, priceChangeRequiredReorder: true, finalState: 'cancelled' };
}
