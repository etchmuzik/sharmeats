// Continue the two actual browser receipts through signed-in driver and dispatcher APIs.
// The credentials file stays outside the uploaded artifact directory.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const output = process.env.E2E_BROWSER_ARTIFACTS;
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const { users, url, anonKey } = read(process.env.E2E_BROWSER_ACCOUNTS_PATH);
const origin = new URL(url).origin;
assert.equal(origin, 'http://127.0.0.1:54321');
const { checkoutOrders } = read(join(output, 'browser-evidence.json'));
const { checked } = read(join(output, 'dashboard-evidence.json'));
const tokens = new Map();
const evidence = { scope: 'Real Chromium checkout, restaurant and dashboards; loopback signed-in API delivery and cash hand-in', results: [], failures: [] };

async function request(role, path, body, discard = false) {
  const response = await fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { apikey: anonKey, Authorization: 'Bearer ' + (tokens.get(role) ?? anonKey), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const code = String(detail.message || detail.code || '').match(/^[A-Z0-9_]{3,70}/)?.[0] || 'request failed';
    throw new Error(role + ' ' + path.split('?')[0] + ' HTTP ' + response.status + ' ' + code);
  }
  if (discard) {
    await response.body?.cancel();
    return;
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function login(role) {
  const { email, password, id } = users[role];
  const session = await request(null, '/auth/v1/token?grant_type=password', { email, password });
  assert.equal(session.user.id, id);
  tokens.set(role, session.access_token);
}

const rpc = (role, name, params, discard) => request(role, '/rest/v1/rpc/' + name, params, discard);
const rows = (role, table, params) => request(role, '/rest/v1/' + table + '?' + new URLSearchParams(params));
async function one(role, table, params) {
  const matches = await rows(role, table, params);
  assert.equal(matches.length, 1, role + ' must see exactly one ' + table + ' row');
  return matches[0];
}
const state = (role, id) => one(role, 'orders', { id: 'eq.' + id,
  select: 'id,short_code,user_id,restaurant_id,assigned_driver_id,rider,status,payment_status,payment_method,total_egp,subtotal_egp,items' });
const respond = (role, offer, accept, discard) => rpc(role, 'driver_respond', { p_assignment_id: offer, p_accept: accept }, discard);

// Refresh the offer using the same compare-and-set operation used by DispatchBoard.
// An automatic dispatch sweep can change the prior offer between the read and the click.
async function sendOffer(order, role, driverId) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await rows('ops', 'order_assignments', {
      order_id: 'eq.' + order, status: 'in.(offered,accepted)', select: 'id',
    });
    assert.ok(current.length <= 1);
    try {
      await rpc('ops', 'dispatch_offer_driver', {
        p_order_id: order, p_driver_id: driverId, p_previous_offer_id: current[0]?.id ?? null,
      });
      return await one(role, 'order_assignments', {
        order_id: 'eq.' + order, driver_id: 'eq.' + driverId, status: 'eq.offered', select: 'id',
      });
    } catch (error) {
      if (!error.message.includes('OFFER_CHANGED') || attempt === 3) throw error;
      await delay(100);
    }
  }
}

async function deliver(id, customer) {
  for (const [role, lng] of [['driver_a', 34.3305], ['driver_b', 34.3306]]) {
    await rpc(role, 'driver_ping', { p_lat: 27.9107, p_lng: lng, p_status: 'online' });
  }
  const drivers = {};
  for (const role of ['driver_a', 'driver_b']) {
    drivers[role] = (await one(role, 'drivers', { profile_id: 'eq.' + users[role].id, select: 'id' })).id;
  }
  const a = await sendOffer(id, 'driver_a', drivers.driver_a);
  await respond('driver_a', a.id, false);
  await respond('driver_a', a.id, false);
  assert.equal((await one('driver_a', 'order_assignments', { id: 'eq.' + a.id, select: 'status' })).status, 'rejected');
  const b = await sendOffer(id, 'driver_b', drivers.driver_b);
  assert.equal((await state(customer, id)).rider, null);
  await respond('driver_b', b.id, true, true);
  await login('driver_b');
  await respond('driver_b', b.id, true);
  const confirmed = await one('ops', 'order_assignments', { order_id: 'eq.' + id, status: 'eq.accepted', select: 'id,driver_id' });
  assert.equal(confirmed.id, b.id);
  assert.equal(confirmed.driver_id, drivers.driver_b);
  assert.equal((await state(customer, id)).rider?.id, drivers.driver_b);
  for (const status of ['picked_up', 'out_for_delivery', 'delivered']) {
    await rpc('driver_b', 'advance_order_status', { p_order_id: id, p_new_status: status, p_note: null });
    assert.equal((await state(customer, id)).status, status);
  }
  return { driverId: drivers.driver_b, declinedOfferId: a.id, acceptedOfferId: b.id };
}

async function settle(id, driverId, amount) {
  const balance = () => rpc('driver_b', 'my_cash_balance', {});
  const handIns = () => rows('ops', 'driver_cash_ledger', {
    driver_id: 'eq.' + driverId, reason: 'eq.hand_in', select: 'id,delta_egp,actor_id',
  });
  const opening = await balance();
  const collection = { p_order_id: id, p_amount: amount };
  await rpc('driver_b', 'mark_cod_collected', collection);
  await rpc('driver_b', 'mark_cod_collected', collection);
  const credit = await one('driver_b', 'driver_cash_ledger', {
    ref_order_id: 'eq.' + id, reason: 'eq.cod_collected', select: 'id,driver_id,delta_egp',
  });
  assert.equal(credit.driver_id, driverId);
  assert.equal(credit.delta_egp, amount);
  assert.equal(await balance(), opening + amount);
  await one('driver_b', 'driver_earnings', { order_id: 'eq.' + id, select: 'order_id' });

  const before = new Set((await handIns()).map(entry => entry.id));
  const cashRequestId = randomUUID();
  const handIn = { p_request_id: cashRequestId, p_driver_id: driverId, p_amount_egp: amount, p_reason: 'hand_in' };
  await rpc('ops', 'record_cash_entry_once', handIn, true);
  await login('ops');
  assert.equal(await rpc('ops', 'record_cash_entry_once', handIn), opening);
  assert.equal(await balance(), opening);
  const posted = (await handIns()).filter(entry => !before.has(entry.id));
  assert.equal(posted.length, 1, 'Lost hand-in acknowledgement must create exactly one debit');
  assert.equal(posted[0].delta_egp, -amount);
  assert.equal(posted[0].actor_id, users.ops.id);
  return { cashRequestId, collectionId: credit.id, handInId: posted[0].id, openingBalanceEgp: opening, closingBalanceEgp: opening };
}

async function runCase(locale) {
  const checkout = checkoutOrders.find(order => order.customerLocale === locale);
  assert.ok(checkout, 'Missing ' + locale + ' customer checkout');
  const id = checkout.browserCheckoutOrderId;
  assert.equal(checkout.restaurantAcceptance, 'restaurant queue UI');
  const board = checked.find(row => row.orderId === id && row.locale === locale);
  assert.deepEqual(board?.merchantActions, ['preparing', 'ready']);
  assert.deepEqual(board?.dispatchObserved, ['preparing', 'ready']);
  const customer = 'customer_' + locale;
  const ready = await state(customer, id);
  assert.equal(ready.user_id, users[customer].id);
  assert.equal(ready.short_code, checkout.shortCode);
  assert.equal(ready.total_egp, checkout.totalEgp);
  assert.equal(ready.status, 'ready');
  const assignments = await deliver(id, customer);
  const cash = await settle(id, assignments.driverId, ready.total_egp);
  const checkedRoles = [customer, 'cook', 'ops'];
  for (const role of checkedRoles) {
    const final = await state(role, id);
    assert.equal(final.status, 'delivered');
    assert.equal(final.payment_status, 'paid');
    assert.equal(final.payment_method, 'cash_on_delivery');
    assert.equal(final.total_egp, ready.total_egp);
    assert.equal(final.short_code, ready.short_code);
    assert.deepEqual(final.items, ready.items);
  }
  return { locale, orderId: id, shortCode: ready.short_code, totalEgp: ready.total_egp, subtotalEgp: ready.subtotal_egp,
    status: 'delivered', payment: 'paid', ...assignments, ...cash, finalAuthenticatedApiReadbacks: checkedRoles };
}

async function main() {
  for (const role of ['customer_ar','customer_en','cook','ops','driver_a','driver_b']) await login(role);
  for (const locale of ['ar', 'en']) {
    try {
      evidence.results.push(await runCase(locale));
      console.log('PASS delivered and balanced browser order', locale);
    } catch (error) {
      console.error('FAIL browser order settlement', locale, error.message);
      evidence.failures.push({ locale, orderId: checkoutOrders.find(o => o.customerLocale === locale)?.browserCheckoutOrderId });
    }
  }
  if (evidence.failures.length) process.exitCode = 1;
}
try {
  await main();
} finally {
  writeFileSync(join(output, 'browser-cash-deliveries.json'), JSON.stringify(evidence, null, 2) + '\n');
}
