import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const fixtureId = n => 'e2e10000-0000-4000-8000-' + String(n).padStart(12, '0');
const remainingOrderNote = 'اكتب رقم الطلب على الكيس';
const remainingOrderAlert = 'sesame';

// Prepare independent orders with real, signed customer and restaurant actors.
// No setup write uses operator or service credentials.
export async function signedApi(fixture, account) {
  const api = new URL(fixture.url);
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  const login = await fetch(new URL('/auth/v1/token?grant_type=password', api), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { apikey: fixture.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  assert.equal(login.status, 200, 'Disposable actor must sign in');
  const session = await login.json();
  assert.equal(session.user.id, account.id);
  return async (path, body) => {
    const response = await fetch(new URL('/rest/v1/' + path, api), {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { apikey: fixture.anonKey, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const codes = [error?.code, error?.message].filter(value =>
        typeof value === 'string' && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3}|[A-Z]+(?:_[A-Z0-9]+)+)$/.test(value) && value.length <= 64);
      throw new Error([path.split('?')[0], 'HTTP', response.status, ...codes].join(' '));
    }
    const payload = await response.text();
    return payload ? JSON.parse(payload) : null;
  };
}

export async function prepareDecisionTicket(fixture, locale, { withRemainingDish = false } = {}) {
  const account = fixture.users['customer_' + locale];
  const [buyer, kitchen] = await Promise.all([signedApi(fixture, account), signedApi(fixture, fixture.users.cook)]);
  const venue = fixtureId(1), address = fixtureId(locale === 'ar' ? 6 : 7);
  const original = fixtureId(21), replacement = fixtureId(locale === 'ar' ? 23 : 22);
  const cart = [{ item_id: original, quantity: 1, modifier_option_ids: [], expected_item_name: 'Plain falafel', expected_base_price_egp: 100 }];
  if (withRemainingDish) {
    const size = fixtureId(3), cheese = fixtureId(4);
    cart.push({ item_id: fixtureId(2), quantity: 2, modifier_option_ids: [size, cheese],
      modifier_quantities: { [cheese]: 2 }, expected_item_name: 'Handoff meal', expected_base_price_egp: 100,
      expected_modifier_labels: { [size]: ['Size', 'Large'], [cheese]: ['Extras', 'Cheese'] },
      expected_modifier_prices: { [size]: 20, [cheese]: 30 }, notes: 'بدون: بصل\nالصوص لوحده' });
  }
  const [prepared] = await buyer('rpc/prepare_cart', { p_restaurant_id: venue, p_cart: cart });
  assert.equal(prepared.subtotal_egp, withRemainingDish ? 400 : 100);
  const [quote] = await buyer('rpc/quote_checkout', { p_restaurant_id: venue, p_address_id: address, p_subtotal_egp: prepared.subtotal_egp });
  const [receipt] = await buyer('rpc/place_order', {
    p_restaurant_id: venue, p_address_id: address, p_cart: cart,
    ...(withRemainingDish ? { p_kitchen_notes: remainingOrderNote, p_aggregate_allergens: [remainingOrderAlert] } : {}),
    p_payment_method: 'cash_on_delivery', p_idempotency_key: randomUUID(), p_customer_phone: '+201000000000', p_expected_total_egp: quote.total_egp,
  });
  const id = receipt.id;
  const orderPath = 'orders?' + new URLSearchParams({id: 'eq.' + id, select:'id,short_code,status,payment_status,total_egp,items,item_recovery_id,kitchen_notes,aggregate_allergens'});
  await kitchen('rpc/advance_order_status', {p_order_id: id,p_new_status:'accepted',p_note:null});
  const [ticket] = await kitchen(orderPath);
  assert.equal(ticket.items.length, cart.length);
  assert.equal(ticket.items[0].itemId, original);
  if (withRemainingDish) {
    assert.equal(ticket.kitchen_notes, remainingOrderNote);
    assert.deepEqual(ticket.aggregate_allergens, [remainingOrderAlert]);
  }
  return {account, buyer, kitchen, orderPath, id, original, replacement, total:quote.total_egp, line:ticket.items[0]};
}

async function prepareCase(fixture, locale) {
  const test = await prepareDecisionTicket(fixture, locale, { withRemainingDish: locale === 'ar' });
  const proposal = await test.kitchen('rpc/propose_order_item_recovery', {
    p_order_id:test.id,p_line_index:0,p_expected_line:test.line,p_replacement_id:test.replacement,p_previous_id:null,
  });
  assert.equal(proposal.status,'pending');
  assert.equal(proposal.mode, locale === 'ar' ? 'cancel_reorder' : 'replace');
  return {...test,proposal};
}

function countDecisions({ id, proposal, account }, status) {
  // Read-only audit of the same order on the disposable database. This counts
  // committed decisions independently of browser request counts and final UI.
  const output = execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres',
    '-XAtq', '-v', 'ON_ERROR_STOP=1', '-v', 'ticket=' + id, '-v', 'proposal=' + proposal.id,
    '-v','buyer=' + account.id, '-v','outcome=' + status], { encoding:'utf8', input: `
      begin read only;
      select count(*) || ':' || count(*) filter (where id=:'proposal' and decided_by=:'buyer'
        and status=:'outcome' and decided_at is not null)
      from private.order_item_recoveries where order_id=:'ticket';
      commit;` });
  assert.equal(output.trim(), '1:1', 'One proposal and one recorded decision by the signed customer');
}

async function reviewRemainingDish({ page, card, labels, buyer, receipt, output }) {
  const before = await buyer('orders?select=id&order=id.asc');
  const cartKey = '@sharmeats:cart:v1';
  assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key))?.lines?.length ?? 0, cartKey), 0);
  const review = card.getByRole('button', { name: labels['substitution.reviewRemaining'], exact: true });
  await review.waitFor();
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === '/rest/v1/rpc/prepare_cart' && r.request().method() === 'POST'),
    review.click(),
  ]);
  assert.ok(response.ok());
  const request = response.request().postDataJSON();
  assert.deepEqual(request.p_cart.map(line => line.item_id), [fixtureId(2)]);
  await page.waitForURL(url => url.pathname === '/cart');
  const remaining = page.getByRole('button', { name: /^Handoff meal,[\s\S]*الصوص لوحده/ });
  await remaining.waitFor();
  assert.equal(await remaining.count(), 1);
  assert.equal(await page.getByRole('button', { name: /^Plain falafel,/ }).count(), 0);
  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.lines?.length === 1, cartKey);
  const [line] = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).lines, cartKey);
  const source = receipt.items.find(item => item.itemId === fixtureId(2));
  assert.equal(line.itemId, source.itemId);
  assert.equal(line.quantity, 2);
  assert.equal(line.quantity, source.quantity);
  assert.equal(line.notes, source.notes);
  assert.deepEqual(line.modifierChoices.map(c => c.optionId).sort(), [fixtureId(3), fixtureId(4)]);
  const cheese = line.modifierChoices.find(c => c.optionId === fixtureId(4));
  assert.equal(cheese.quantity, 2);
  assert.equal(cheese.priceDeltaEgp, 30);
  const subtotal = line.quantity * (line.basePriceEgp + line.modifierChoices.reduce((sum, c) => sum + c.priceDeltaEgp, 0));
  assert.equal(subtotal, 300);
  assert.equal(subtotal, source.lineTotalEgp);
  await page.screenshot({ path: resolve(output, 'cancelled-order-remaining-cart-ar.png') });
  await page.getByTestId('cart-checkout').click();
  await page.waitForURL(url => url.pathname === '/checkout');
  const kitchenNote = page.getByRole('textbox', { name: labels['checkout.kitchenBriefingTitle'], exact: true });
  await kitchenNote.waitFor();
  assert.equal(await kitchenNote.inputValue(), remainingOrderNote);
  const alert = page.getByTestId('checkout-order-allergies').getByRole('checkbox', {
    name: labels['allergy.' + remainingOrderAlert], exact: true,
  });
  await alert.waitFor();
  assert.equal(await alert.isChecked(), true);
  await kitchenNote.scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(output, 'cancelled-order-remaining-checkout-ar.png') });
  // These are editable instructions on a new draft, independent of the cancelled receipt.
  const updatedNote = remainingOrderNote + ' من فضلك';
  await kitchenNote.fill(updatedNote);
  assert.equal(await kitchenNote.inputValue(), updatedNote);
  await alert.click();
  assert.equal(await alert.isChecked(), false);
  await alert.click();
  assert.equal(await alert.isChecked(), true);
  assert.deepEqual(await buyer('orders?select=id&order=id.asc'), before);
  const [original] = await buyer('orders?' + new URLSearchParams({ id: 'eq.' + receipt.id, select: 'status,kitchen_notes,aggregate_allergens' }));
  assert.equal(original.status, 'cancelled');
  assert.equal(original.kitchen_notes, remainingOrderNote);
  assert.deepEqual(original.aggregate_allergens, [remainingOrderAlert]);
  return { itemId: line.itemId, meals: line.quantity, cheesePortionsPerMeal: cheese.quantity, notesPreserved: true,
    subtotalEgp: subtotal, editableOrderNote: true, editableOrderAllergy: remainingOrderAlert, newOrders: 0 };
}

export async function verifyKitchenDecision({ page, metro, api, fixture, locale, output }) {
  assert.ok(['en','ar'].includes(locale));
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  const test = await prepareCase(fixture, locale);
  const approve = locale === 'en';
  const decision = approve ? 'approve' : 'cancel_order';
  const status = approve ? 'approved' : 'cancelled';
  const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
  const pathname = '/order/' + test.id;
  await page.goto(metro.url + pathname, { waitUntil:'domcontentloaded' });
  const tracking = page.getByTestId('order-tracking-screen');
  const card = page.getByTestId('order-kitchen-request');
  await tracking.getByText('Plain falafel', {exact:true}).waitFor();
  await card.getByText(labels[approve ? 'substitution.pending' : 'substitution.unavailable'], {exact:true}).waitFor();

  // Format in the same browser ICU runtime as the actual app; hosts can spell a zone differently.
  const browserTime = await page.evaluate(({locale,at}) => new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en', {
    timeZone:'Africa/Cairo',weekday:'short',hour:'numeric',minute:'2-digit',timeZoneName:'short',
  }).format(Date.parse(at)), {locale,at:test.proposal.expires_at});
  await card.getByText(labels['substitution.deadline'].replace('{time}',browserTime),{exact:true}).waitFor();
  if (!approve) assert.equal(await card.getByText(labels['substitution.suggested'],{exact:true}).count(),0);

  const post = api.origin + '/rest/v1/rpc/decide_order_item_recovery';
  const reads = { before: { order:0, proposal:0 }, after: { order:0, proposal:0 } };
  let writes = 0, placements = 0;
  let committed;
  let interceptError;
  const observe = request => {
    const url = new URL(request.url());
    if (url.origin !== api.origin) return;
    if (url.pathname === '/rest/v1/rpc/place_order' && request.method() === 'POST') placements++;
    const counts = committed ? reads.after : reads.before;
    if (url.pathname === '/rest/v1/orders' && request.method() === 'GET' && url.searchParams.get('id') === 'eq.' + test.id) counts.order++;
    if (url.pathname === '/rest/v1/rpc/get_order_item_recovery' && request.method() === 'POST' &&
        request.postDataJSON()?.p_order_id === test.id) counts.proposal++;
  };
  const dropResponse = async route => {
    if (route.request().method() !== 'POST') return route.continue();
    writes++;
    try {
      assert.equal(writes, 1, 'A response loss may never resend the choice');
      assert.deepEqual(route.request().postDataJSON(), {p_proposal_id:test.proposal.id,p_decision:decision});
      const serverResponse = await route.fetch({maxRedirects:0});
      assert.equal(serverResponse.status(), 200);
      const saved = await serverResponse.json();
      assert.equal(saved.order_id,test.id);
      assert.equal(saved.id,test.proposal.id);
      assert.equal(saved.status,status);
      committed = saved;
    } catch (error) {
      interceptError = error;
    } finally {
      await route.abort('failed');
    }
  };
  const button = key => card.getByRole('button', {name:labels[key],exact:true});
  if (!approve) assert.equal(await button('substitution.reviewReplacement').count(),0);
  await button(approve ? 'substitution.reviewReplacement' : 'substitution.reviewCancellation').click();
  await card.getByText(labels[approve ? 'substitution.confirmApproval' : 'substitution.confirmCancellation'], {exact:true}).waitFor();
  page.on('request',observe);
  await page.route(post,dropResponse);
  try {
    await button(approve ? 'substitution.approve' : 'substitution.cancel').click();
    await card.getByText(labels['substitution.' + status], {exact:true}).waitFor();
    if (interceptError) throw interceptError;
    assert.ok(committed && reads.before.order && reads.before.proposal && reads.after.order && reads.after.proposal,
      'The browser must read the exact order and proposal before and after the dropped decision acknowledgment');
    const lineName = approve ? 'Plain foul' : 'Plain falafel';
    // The receipt line is a separate exact-text node. The proposal card labels lines with a quantity prefix.
    await tracking.getByText(lineName, {exact:true}).waitFor();
    assert.equal(await button('substitution.reviewReplacement').count(),0);
    assert.equal(await button('substitution.reviewCancellation').count(),0);
    assert.equal(new URL(page.url()).pathname,pathname);
    const [buyerOrder] = await test.buyer(test.orderPath);
    const [kitchenOrder] = await test.kitchen(test.orderPath);
    assert.deepEqual(buyerOrder,kitchenOrder);
    assert.equal(buyerOrder.total_egp,test.total);
    assert.equal(buyerOrder.status,approve ? 'accepted' : 'cancelled');
    assert.equal(buyerOrder.payment_status,'pending');
    assert.equal(buyerOrder.item_recovery_id,null);
    assert.equal(buyerOrder.items.length,approve ? 1 : 2);
    assert.equal(buyerOrder.items[0].itemId,approve ? test.replacement : test.original);
    countDecisions(test,status);
    // A reload must read the terminal decision without resubmitting it or placing an order.
    assert.equal(placements, 0);
    assert.equal(writes, 1);
    const decisionWritesBeforeReload = writes;
    await page.reload({waitUntil:'domcontentloaded'});
    await card.getByText(labels['substitution.' + status], {exact:true}).waitFor();
    await tracking.getByText(lineName, {exact:true}).waitFor();
    assert.equal(writes, decisionWritesBeforeReload);
    assert.equal(placements, 0);
    const evidence = {locale,orderId:test.id,shortCode:buyerOrder.short_code,proposalId:test.proposal.id,decision,status,
      responseLostAfterCommit:true,reads,decisionRequests:writes,recordedDecisions:1,totalEgp:buyerOrder.total_egp,receiptItem:lineName};
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({path:resolve(output,'kitchen-decision-' + locale + '.png')});
    if (!approve) {
      evidence.remainingCart = await reviewRemainingDish({ page, card, labels, buyer: test.buyer, receipt: buyerOrder, output });
      // The cancelled receipt remains available after reviewing and editing the new draft.
      await page.goto(metro.url + pathname, { waitUntil: 'domcontentloaded' });
      await card.getByText(labels['substitution.cancelled'], { exact: true }).waitFor();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await card.getByText(labels['substitution.cancelled'], { exact: true }).waitFor();
      await tracking.getByText('Plain falafel', { exact: true }).waitFor();
      await tracking.getByText('Handoff meal', { exact: true }).waitFor();
      assert.equal(writes, decisionWritesBeforeReload);
      assert.equal(placements, 0);
      evidence.placementRequests = placements;
      evidence.decisionWritesAfterReload = writes - decisionWritesBeforeReload;
    }
    writeFileSync(resolve(output,'kitchen-decision-' + locale + '.json'), JSON.stringify(evidence,null,2) + '\n');
    console.log('PASS signed browser', locale, decision, 'after dropped committed response on the same receipt');
  } finally {
    page.off('request',observe);
    await page.unroute(post,dropResponse);
  }
}
