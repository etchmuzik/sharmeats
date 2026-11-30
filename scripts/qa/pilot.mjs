// Pilot acceptance on the disposable loopback Supabase instance prepared by order-handoff.mjs.
// Fixture SQL may advance test clocks and restrict the staging driver pool. All order,
// dispatch, wallet and settlement transitions use the same signed-in RPCs as the apps.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const signedOnly = process.argv[2] === '--signed-orders-only';
assert.deepEqual(process.argv.slice(2), signedOnly ? ['--signed-orders-only'] : []);
const root = fileURLToPath(new URL('../../', import.meta.url));
const db = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const fixture = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
const api = new URL(fixture.url);
assert.equal(api.origin, 'http://127.0.0.1:54321');
const initial = JSON.parse(readFileSync(process.env.E2E_EVIDENCE_PATH, 'utf8'));
const out = process.env.E2E_PILOT_EVIDENCE_PATH;
assert.ok(out, 'E2E_PILOT_EVIDENCE_PATH is required');
const pilot = { scope: 'Loopback role-authenticated staging HTTP. Server clock fixtures for expiry, discarded HTTP acknowledgements and Chromium transport offline/online.', orders: [], browser: [], checks: [], failures: [] };
pilot.coverage = {
  suite: signedOnly ? 'ten signed staging orders' : 'ten signed staging orders plus two app-browser orders',
  appBrowserReceipts: signedOnly
    ? { status: 'separate workflow', workflow: 'Order handoff on local Supabase', artifact: 'order-route-screens/browser-cash-deliveries.json' }
    : { status: 'required in this run' },
  revision: process.env.GITHUB_SHA ?? null,
  run: process.env.GITHUB_RUN_ID ?? null,
  attempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
};
const save = () => writeFileSync(out, JSON.stringify(pilot, null, 2) + '\n');
const sessions = {};
const idFor = n => 'e2e10000-0000-4000-8000-' + String(n).padStart(12, '0');
function id(value) {
  assert.match(value, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  return value;
}
const venue = idFor(1);
function sql(stmt) {
  return execFileSync('psql', [db, '-XqtA', '-v', 'ON_ERROR_STOP=1', '-c', stmt], { cwd: root, encoding: 'utf8' }).trim();
}
function verifyLifecycle(orderId) {
  execFileSync('psql', [db, '-Xq', '-v', 'ON_ERROR_STOP=1', '-v', "order_id='" + id(orderId) + "'",
    '-f', 'supabase/tests/pilot_lifecycle_assertions.sql'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
}
async function request(token, path, body, lose = false) {
  const response = await fetch(new URL(path, api), {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
    headers: { apikey: fixture.anonKey, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw Error(path.split('?')[0] + ' HTTP ' + response.status + ' ' + String(err.code ?? '') + ' '
      + String(err.message ?? '').match(/^[A-Z0-9_]+/)?.[0]);
  }
  if (lose) { await response.body?.cancel(); return; }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
async function login(role) {
  const { email, password, id: expected } = fixture.users[role];
  const session = await request(fixture.anonKey, '/auth/v1/token?grant_type=password', { email, password });
  assert.equal(session.user.id, expected);
  sessions[role] = session.access_token;
}
function rpc(role, name, body = {}, lose = false) {
  return request(sessions[role], '/rest/v1/rpc/' + name, body, lose);
}
function read(role, table, query) {
  return request(sessions[role], '/rest/v1/' + table + '?' + new URLSearchParams(query));
}
async function order(role, orderId) {
  const rows = await read(role, 'orders', { id: 'eq.' + id(orderId),
    select: 'id,short_code,status,payment_status,total_egp,subtotal_egp,delivery_fee_egp,service_fee_egp,small_order_fee_egp,discount_egp,tip_egp,items,assigned_driver_id' });
  assert.equal(rows.length, 1, role + ' sees the order');
  return rows[0];
}
const advance = (role, orderId, status, lose = false) => rpc(role, 'advance_order_status', {
  p_order_id: orderId, p_new_status: status, p_note: null,
}, lose);
async function check(label, action) {
  try {
    const details = await action();
    pilot.checks.push({ label, result: 'pass', details });
    console.log('PASS ' + label);
  } catch (err) {
    const reason = String(err.message).slice(0, 500);
    pilot.failures.push({ label, reason });
    console.error('FAIL ' + label + ' ' + reason);
  } finally { save(); }
}
function cashOrderSummary(role, o, label) {
  assert.equal(o.total_egp, o.subtotal_egp + o.delivery_fee_egp + (o.service_fee_egp || 0)
    + (o.small_order_fee_egp || 0) + (o.tip_egp || 0) - (o.discount_egp || 0));
  return { label, role, id: o.id, code: o.short_code, status: o.status, payment: o.payment_status,
    totalEgp: o.total_egp, subtotalEgp: o.subtotal_egp, deliveryFeeEgp: o.delivery_fee_egp,
    serviceFeeEgp: o.service_fee_egp, smallOrderFeeEgp: o.small_order_fee_egp, discountEgp: o.discount_egp };
}
async function checkout(role, mode) {
  const address = idFor(role === 'customer_ar' ? 6 : 7);
  const meal = idFor(2), large = idFor(3), cheese = idFor(4);
  const cart = [{ item_id: meal, quantity: 1, modifier_option_ids: [large, cheese],
    expected_item_name: 'Handoff meal', expected_base_price_egp: 100,
    expected_modifier_prices: { [large]: 20, [cheese]: 15 },
    expected_modifier_labels: { [large]: ['Size','Large'], [cheese]: ['Extras','Cheese'] } }];
  const [prepared] = await rpc(role, 'prepare_cart', { p_restaurant_id: venue, p_cart: cart });
  assert.equal(prepared.subtotal_egp, 135);
  const [quote] = await rpc(role, 'quote_checkout', { p_restaurant_id: venue, p_address_id: address, p_subtotal_egp: 135 });
  const key = randomUUID();
  const body = { p_restaurant_id: venue, p_address_id: address, p_cart: cart, p_payment_method: 'cash_on_delivery',
    p_customer_phone: '+201000000000', p_idempotency_key: key, p_expected_total_egp: quote.total_egp };
  if (mode === 'price') await assert.rejects(rpc(role, 'place_order', { ...body, p_expected_total_egp: quote.total_egp + 1 }), /ORDER_PRICE_CHANGED/);
  if (mode === 'stock') {
    await rpc('cook','merchant_set_modifier_option_available',{p_option_id: cheese,p_available: false});
    try { await assert.rejects(rpc(role,'place_order',body), /MODIFIER_UNAVAILABLE/); }
    finally { await rpc('cook','merchant_set_modifier_option_available',{p_option_id: cheese,p_available: true}); }
  }
  if (mode === 'reconnect') {
    await rpc(role, 'place_order', body, true);
    await login(role);
  }
  const [receipt] = await rpc(role, 'place_order', body);
  assert.equal(receipt.total_egp, quote.total_egp);
  const matching = await read(role, 'orders', { idempotency_key: 'eq.' + key, select: 'id' });
  assert.deepEqual(matching, [{id:receipt.id}]);
  return receipt.id;
}
async function exercise(label, role, mode, journey) {
  await check(label, async () => {
    const orderId = await checkout(role, mode);
    try {
      const initialOrder = await order('cook',orderId);
      assert.equal(initialOrder.items[0].lineTotalEgp, 135);
      await journey(role, orderId);
      const terminal = await order(role, orderId);
      assert.deepEqual(terminal.items, initialOrder.items);
      assert.equal(terminal.total_egp, initialOrder.total_egp);
      verifyLifecycle(orderId);
      pilot.orders.push(cashOrderSummary(role, terminal, label));
      return orderId;
    } catch (err) {
      // Close only this audit-owned order before the next independent case.
      const observed = await order(role,orderId).catch(() => null);
      if (observed && !['delivered','rejected','cancelled'].includes(observed.status)) {
        await advance('ops',orderId,'cancelled').catch(() => {});
      }
      throw Error(orderId + ' ' + err.message);
    }
  });
}
async function ping(role, status) {
  await rpc(role,'driver_ping',{p_lat:27.9107,p_lng:34.3305,p_status:status});
}
async function noDriverExpiry(role, orderId) {
  const exclusions = sql("select coalesce(json_agg(id),'[]'::json) from drivers where is_active and id not in ('"+idFor(8)+"','"+idFor(9)+"')");
  const seedDrivers = JSON.parse(exclusions).map(id);
  const seeds = seedDrivers.map(x => "'" + x + "'").join(',');
  if (seeds) sql('update drivers set is_active=false where id in (' + seeds + ')');
  try {
    await Promise.all([ping('driver_a','offline'),ping('driver_b','offline')]);
    await advance('cook',orderId,'accepted');
    // Age just this test clock; the production scheduler and order state machine still decide the outcomes.
    sql("update orders set placed_at=now()-interval '11 minutes',dispatch_eligible_at=now()-interval '1 minute' where id='"+id(orderId)+"'");
    sql('select public.dispatch_sweep();');
    assert.equal((await order('ops',orderId)).assigned_driver_id,null);
    sql('select public.dispatch_churn_watchdog(); select private.sync_order_ops_exceptions();');
    const queue = await rpc('ops','order_ops_exception_queue');
    assert.ok(queue.some(x => x.order_id===orderId && x.reasons.includes('undispatched')), 'no-driver incident reaches operations');
    await ping('driver_a','online');
    await rpc('ops','dispatch_offer_driver',{p_order_id:orderId,p_driver_id:idFor(8),p_previous_offer_id:null});
    const [offer] = await read('driver_a','order_assignments',{order_id:'eq.'+orderId,driver_id:'eq.'+idFor(8),status:'eq.offered',select:'id'});
    assert.ok(offer);
    await ping('driver_a','offline');
    sql("update order_assignments set offer_expires_at=now()-interval '1 second' where id='"+id(offer.id)+"'");
    await assert.rejects(rpc('driver_a','driver_respond',{p_assignment_id:offer.id,p_accept:true}), /OFFER_EXPIRED|ALREADY_RESPONDED/);
    sql('select public.dispatch_sweep();');
    assert.equal(sql("select status from order_assignments where id='"+id(offer.id)+"'"),'expired');
    assert.equal((await order('ops',orderId)).assigned_driver_id,null);
    await advance('ops',orderId,'cancelled');
  } finally {
    if (seeds) sql('update drivers set is_active=true where id in ('+seeds+')');
    await Promise.all([ping('driver_a','online'),ping('driver_b','online')]);
  }
}
async function offlineCancellation(role, orderId) {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    // Run on the disposable gateway origin, using ordinary signed-in requests.
    await page.goto(new URL('/auth/v1/health', api).href);
    const path = '/rest/v1/rpc/advance_order_status';
    const failures = [];
    page.on('requestfailed', req => {
      if (new URL(req.url()).pathname === path) failures.push(req.failure()?.errorText);
    });
    const submit = () => page.evaluate(async ({ path, auth, key, orderId }) => {
      try {
        const response = await fetch(path, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + auth, apikey: key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ p_order_id: orderId, p_new_status: 'cancelled', p_note: null }),
        });
        return { status: response.status };
      } catch (err) {
        return { networkError: err.name };
      }
    }, { path, auth: sessions[role], key: fixture.anonKey, orderId });
    await context.setOffline(true);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    assert.deepEqual(await submit(), { networkError: 'TypeError' });
    assert.ok(failures.includes('net::ERR_INTERNET_DISCONNECTED'));
    assert.equal((await order('cook', orderId)).status, 'placed');
    await context.setOffline(false);
    assert.equal(await page.evaluate(() => navigator.onLine), true);
    const response = await submit();
    assert.ok(response.status >= 200 && response.status < 300);
    assert.equal((await order('cook', orderId)).status, 'cancelled');
    assert.equal(sql("select count(*) from order_status_events where order_id='" + id(orderId) + "' and status='cancelled'"), '1');
    pilot.network = { orderId, offlineRequest: 'ERR_INTERNET_DISCONNECTED',
      merchantObservedWhileOffline: 'placed', merchantObservedAfterRetry: 'cancelled', terminalEvents: 1 };
  } finally {
    await browser.close();
  }
}
async function duplicateAccept(role, orderId) {
  await advance('cook',orderId,'accepted',true);
  await login('cook');
  try { await advance('cook',orderId,'accepted'); }
  catch(err) { assert.match(err.message,/INVALID_TRANSITION|ILLEGAL_TRANSITION|TRANSITION_NOT_ALLOWED/); }
  assert.equal(sql("select count(*) from order_status_events where order_id='"+id(orderId)+"' and status='accepted'"),'1');
  await advance('cook',orderId,'rejected');
}
async function newCustomerLimit() {
  const role = 'customer_ar';
  const customer = id(fixture.users[role].id);
  assert.equal(sql("select created_at > now()-interval '24 hours' from public.users where id='" + customer + "'"), 't');
  const limit = Number(sql("select (value #>> '{}')::integer from public.platform_settings where key='cod_max_orders_new_user_24h'"));
  assert.equal(limit, 5, 'The staging fixture retains the standard five-order new-customer COD guard');
  const count = () => Number(sql("select count(*) from public.orders where user_id='" + customer
    + "' and payment_method='cash_on_delivery' and placed_at>now()-interval '24 hours'"));
  const prior = count();
  assert.ok(prior <= limit);
  const controlOrders = [];
  for (let remaining = limit - prior; remaining > 0; remaining--) {
    const controlId = await checkout(role, 'normal');
    await advance(role, controlId, 'cancelled');
    verifyLifecycle(controlId);
    controlOrders.push(controlId);
  }
  assert.equal(count(), limit);
  await assert.rejects(checkout(role, 'normal'), /NEW_USER_ORDER_LIMIT/);
  assert.equal(count(), limit);
  return { limit, countBeforeBlockedAttempt: limit, countAfterBlockedAttempt: limit, additionalControlOrders: controlOrders };
}
async function financeChecks() {
  const first = initial.results.find(r=>r.locale==='en');
  const customer = fixture.users.customer_en.id;
  const wallet = async () => (await read('customer_en','customer_credit_balance',{user_id:'eq.'+customer,select:'balance_egp'}))[0]?.balance_egp ?? 0;
  await check('order credit visible in customer wallet and capped',async ()=>{
    const before = await wallet();
    const body = {p_user_id:customer,p_amount_egp:12,p_reason:'refund',p_order_id:first.orderId};
    await rpc('support_admin','admin_issue_credit',body);
    assert.equal(await wallet(),before+12);
    await assert.rejects(rpc('support_admin','admin_issue_credit',{...body,p_amount_egp:first.totalEgp}),/ORDER_CREDIT_LIMIT_EXCEEDED/);
    assert.equal(await wallet(),before+12);
    return {orderId:first.orderId,creditedEgp:12};
  });
  await check('weekly statement draft, finalization, paid reference and overlapping period',async ()=>{
    const [start,end] = sql("select (current_date-extract(dow from current_date)::int)::text||'|'||(current_date-extract(dow from current_date)::int+6)::text").split('|');
    await rpc('support_admin','generate_settlements',{p_period_start:start,p_period_end:end});
    const [s] = await read('support_admin','restaurant_settlements',{restaurant_id:'eq.'+venue,period_start:'eq.'+start,period_end:'eq.'+end,select:'id,status,order_count,net_payable_egp'});
    assert.equal(s.status,'draft');
    const expected = sql("select count(*)||'|'||(coalesce(sum(subtotal_egp) filter(where payment_method<>'cash_on_delivery'),0)-sum(commission_egp)+coalesce(sum(discount_egp) filter(where payment_method='cash_on_delivery'),0))::bigint from order_financials where restaurant_id='"+venue+"' and delivered_at::date between '"+start+"' and '"+end+"'");
    assert.equal(s.order_count+'|'+s.net_payable_egp, expected);
    await rpc('support_admin','finalize_settlement',{p_settlement_id:s.id});
    await assert.rejects(rpc('support_admin','mark_settlement_paid',{p_settlement_id:s.id,p_reference:' '}),/REFERENCE_REQUIRED/);
    const reference='PILOT-'+randomUUID();
    await rpc('support_admin','mark_settlement_paid',{p_settlement_id:s.id,p_reference:reference});
    const [paid]=await read('support_admin','restaurant_settlements',{id:'eq.'+s.id,select:'status,paid_reference'});
    assert.deepEqual(paid,{status:'paid',paid_reference:reference});
    await rpc('support_admin','generate_settlements',{p_period_start:start,p_period_end:end});
    const later=sql("select ('"+end+"'::date+1)::text");
    await assert.rejects(rpc('support_admin','generate_settlements',{p_period_start:start,p_period_end:later}),/23P01/);
    return {statement:s.id,orderCount:s.order_count,netPayableEgp:s.net_payable_egp};
  });
}
async function verifyBrowserOrders() {
  const browserFile=join(process.env.E2E_BROWSER_ARTIFACTS,'browser-cash-deliveries.json');
  await check('two browser orders reconciled on the same identifiers',async ()=>{
    assert.ok(existsSync(browserFile),'Browser cash-delivery evidence is missing');
    const b=JSON.parse(readFileSync(browserFile,'utf8'));
    assert.deepEqual(b.failures,[]);
    assert.deepEqual(b.results.map(x=>x.locale).sort(),['ar','en']);
    for(const row of b.results){
      verifyLifecycle(row.orderId);
      const o=await order('customer_'+row.locale,row.orderId);
      assert.equal(o.total_egp,row.totalEgp);assert.equal(o.status,'delivered');
      assert.equal(o.payment_status,'paid');
      assert.equal(sql("select count(*) from driver_cash_entry_receipts where request_id='"+id(row.cashRequestId)+"' and driver_id='"+id(row.driverId)+"'"),'1');
      pilot.browser.push(cashOrderSummary('customer_'+row.locale,o,'browser checkout through delivery and driver hand-in'));
    }
    return pilot.browser.map(x=>x.id);
  });
}
async function run() {
  assert.equal(sql("select not exists(select from public.platform_settings where key='functions_base_url' and coalesce(value #>> '{}','')<>'')"),'t');
  await Promise.all(['customer_en','customer_ar','cook','driver_a','driver_b','ops','support_admin'].map(login));
  // Two distinct QA cohorts: a week-old returning customer and a first-day
  // customer. Only the disposable English profile's fixture clock is aged.
  const returningCustomer = id(fixture.users.customer_en.id);
  assert.equal(sql("update public.users set created_at=now()-interval '7 days' where id='"
    + returningCustomer + "' returning id"), returningCustomer);
  pilot.customerCohorts = { customer_en: 'returning, 7-day fixture', customer_ar: 'new, original fixture clock' };
  for(const row of initial.results) {
    await check('delivered API order '+row.locale,async ()=>{
      const role='customer_'+row.locale;
      const o=await order(role,row.orderId);
      assert.equal(o.status,'delivered');
      assert.equal(o.payment_status,'paid');
      verifyLifecycle(o.id);
      pilot.orders.push(cashOrderSummary(role,o,'delivered with offer decline and reconnect'));
      return o.id;
    });
  }
  await check('two orders reconcile to partial and final hand-ins', async () => {
    const handoff = initial.cashHandoff;
    assert.deepEqual(handoff.orderIds, initial.results.map(row => row.orderId));
    assert.equal(new Set(handoff.orderIds).size, 2);
    assert.equal(new Set(handoff.cashRequestIds).size, 2);
    const collected = initial.results.reduce((sum, row) => sum + row.totalEgp, 0);
    assert.equal(handoff.collectedEgp, collected);
    assert.equal(handoff.firstHandInEgp + handoff.remainingHandInEgp, collected);
    assert.equal(handoff.finalBalanceEgp, 0);
    assert.equal(handoff.postedHandIns, 2);
    const expected = [
      [handoff.firstHandInEgp, handoff.remainingHandInEgp],
      [handoff.remainingHandInEgp, 0],
    ];
    for (const [index, requestId] of handoff.cashRequestIds.entries()) {
      const receipt = sql("select amount_egp,balance_after from public.driver_cash_entry_receipts where request_id='"
        + id(requestId) + "' and driver_id='" + id(handoff.driverId) + "' and reason='hand_in'");
      assert.equal(receipt, expected[index].join('|'));
    }
    return handoff;
  });
  await exercise('customer cancels while placed','customer_en','normal',(who,oid)=>advance(who,oid,'cancelled'));
  await exercise('kitchen rejects before preparation','customer_ar','normal',(_,oid)=>advance('cook',oid,'rejected'));
  await exercise('repeated kitchen acceptance does not duplicate event','customer_en','normal',duplicateAccept);
  await exercise('lost checkout acknowledgement, offline cancellation and online recovery','customer_ar','reconnect',offlineCancellation);
  await exercise('requote after rejected stale total','customer_en','price',(who,oid)=>advance(who,oid,'cancelled'));
  await exercise('stock changes after prepared cart','customer_ar','stock',(_,oid)=>advance('cook',oid,'rejected'));
  await exercise('expired offer and no-driver operations recovery','customer_en','normal',noDriverExpiry);
  await exercise('kitchen rejection visible after customer signs back in','customer_en','normal',async(who,oid)=>{
    await advance('cook',oid,'rejected',true); await login(who); assert.equal((await order(who,oid)).status,'rejected');
  });
  await check('new customer daily cash order limit still enforced', newCustomerLimit);
  await financeChecks();
  if (!signedOnly) await verifyBrowserOrders();
  await check('ten distinct staged orders verified',async ()=>{
    assert.equal(new Set(pilot.orders.map(x=>x.id)).size,10);return 10;
  });
}
try { await run(); } catch(err){ pilot.failures.push({label:'pilot setup or execution',reason:String(err.message).slice(0,500)}); }
save();
if(pilot.failures.length)process.exitCode=1;
