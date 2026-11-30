import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const fixtureId = n => 'e2e10000-0000-4000-8000-' + String(n).padStart(12, '0');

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
    assert.ok(response.ok, path.split('?')[0] + ' HTTP ' + response.status);
    const payload = await response.text();
    return payload ? JSON.parse(payload) : null;
  };
}

export async function prepareDecisionTicket(fixture, locale) {
  const account = fixture.users['customer_' + locale];
  const [buyer, kitchen] = await Promise.all([signedApi(fixture, account), signedApi(fixture, fixture.users.cook)]);
  const venue = fixtureId(1), address = fixtureId(locale === 'ar' ? 6 : 7);
  const original = fixtureId(21), replacement = fixtureId(locale === 'ar' ? 23 : 22);
  const [quote] = await buyer('rpc/quote_checkout', { p_restaurant_id: venue, p_address_id: address, p_subtotal_egp: 100 });
  const [receipt] = await buyer('rpc/place_order', {
    p_restaurant_id: venue, p_address_id: address,
    p_cart: [{ item_id: original, quantity: 1, modifier_option_ids: [], expected_item_name: 'Plain falafel', expected_base_price_egp: 100 }],
    p_payment_method: 'cash_on_delivery', p_idempotency_key: randomUUID(), p_customer_phone: '+201000000000', p_expected_total_egp: quote.total_egp,
  });
  const id = receipt.id;
  const orderPath = 'orders?' + new URLSearchParams({id: 'eq.' + id, select:'id,short_code,status,payment_status,total_egp,items,item_recovery_id'});
  await kitchen('rpc/advance_order_status', {p_order_id: id,p_new_status:'accepted',p_note:null});
  const [ticket] = await kitchen(orderPath);
  assert.equal(ticket.items.length, 1);
  assert.equal(ticket.items[0].itemId, original);
  return {account, buyer, kitchen, orderPath, id, original, replacement, total:quote.total_egp, line:ticket.items[0]};
}

async function prepareCase(fixture, locale) {
  const test = await prepareDecisionTicket(fixture, locale);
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
  let writes = 0;
  let committed;
  let interceptError;
  const observe = request => {
    const url = new URL(request.url());
    if (url.origin !== api.origin) return;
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
    assert.equal(buyerOrder.items.length,1);
    assert.equal(buyerOrder.items[0].itemId,approve ? test.replacement : test.original);
    countDecisions(test,status);
    // Reopening the same receipt must not submit a decision again.
    await page.reload({waitUntil:'domcontentloaded'});
    await card.getByText(labels['substitution.' + status], {exact:true}).waitFor();
    await tracking.getByText(lineName, {exact:true}).waitFor();
    assert.equal(writes,1);
    const evidence = {locale,orderId:test.id,shortCode:buyerOrder.short_code,proposalId:test.proposal.id,decision,status,
      responseLostAfterCommit:true,reads,decisionRequests:writes,recordedDecisions:1,totalEgp:buyerOrder.total_egp,receiptItem:lineName};
    writeFileSync(resolve(output,'kitchen-decision-' + locale + '.json'), JSON.stringify(evidence,null,2) + '\n');
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({path:resolve(output,'kitchen-decision-' + locale + '.png')});
    console.log('PASS signed browser', locale, decision, 'after dropped committed response on the same receipt');
  } finally {
    page.off('request',observe);
    await page.unroute(post,dropResponse);
  }
}
