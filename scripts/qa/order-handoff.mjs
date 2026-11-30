// Run against the disposable local Supabase CLI stack after its normal migrations.
// Admin access and local psql provision synthetic accounts/fixtures. Every order,
// ticket, offer and settlement below goes through a signed-in role's public API.
import assert from 'node:assert/strict';
import { checkHandoffContact } from './order-handoff-interruptions.mjs';
import { checkCartKitchen } from './order-cart-kitchen.mjs';
import { checkItemRecovery } from './order-item-recovery.mjs';
import { checkNewBuyerLimit } from './order-new-buyer-limit.mjs';
import { checkDispatchReceipts } from './order-dispatch-receipt.mjs';
import { checkScheduledDispatch } from './order-scheduled-dispatch.mjs';
import { checkKitchenProgress } from './order-kitchen-progress.mjs';
import { checkTimedStock } from './order-timed-stock.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dbUrl = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const venue = fixture(1), meal = fixture(2), large = fixture(3), cheese = fixture(4), onion = fixture(5);
const results = [];
const attemptRun = randomUUID();
const users = {};
let api, anonKey, adminKey;

function fixture(number) { return 'e2e10000-0000-4000-8000-' + String(number).padStart(12, '0'); }

function stackSettings() {
  // stdout contains credentials. Keep the buffer in process and never print it.
  const provided = process.env;
  if (provided.SUPABASE_ANON_KEY && provided.SUPABASE_SERVICE_ROLE_KEY) return {
    url: provided.SUPABASE_URL ?? 'http://127.0.0.1:54321',
    anon: provided.SUPABASE_ANON_KEY, service: provided.SUPABASE_SERVICE_ROLE_KEY,
  };
  const output = execFileSync('supabase', ['status', '-o', 'env'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const fields = Object.fromEntries([...output.matchAll(/^(\w+)="([^"]*)"$/gm)].map(match => [match[1], match[2]]));
  return { url: fields.API_URL, anon: fields.ANON_KEY, service: fields.SERVICE_ROLE_KEY };
}

async function request(token, path, { method = 'GET', body, discardResponse = false } = {}) {
  const response = await fetch(new URL(path, api), {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { apikey: token === adminKey ? adminKey : anonKey, Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    // Only stable error codes/messages from the local service; no JWTs or account payloads.
    const message = String(payload.message ?? '');
    const code = [payload.code, payload.error_code, message.match(/^[A-Z][A-Z0-9_]{3,}$/)?.[0]]
      .filter(value => typeof value === 'string' && /^[a-zA-Z0-9_]{1,70}$/.test(value));
    const column = message.match(/\b(?:column|relation|constraint) ["']?([A-Za-z_][A-Za-z0-9_.]*)["']?(?:\s|$)/i)?.[1];
    throw new Error([`${method} ${path.split('?')[0]} HTTP ${response.status}`, ...code, column].filter(Boolean).join(' '));
  }
  if (discardResponse) {
    await response.body?.cancel();
    return;
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function rpc(who, name, body, discardResponse = false) {
  return request(users[who].token, '/rest/v1/rpc/' + name, { method: 'POST', body, discardResponse });
}

function rows(who, table, filter) {
  return request(users[who].token, '/rest/v1/' + table + '?' + new URLSearchParams(filter));
}

async function one(who, table, filter) {
  const matches = await rows(who, table, filter);
  assert.equal(matches.length, 1, `${who} must see one ${table} record`);
  return matches[0];
}

async function signIn(who) {
  const u = users[who];
  const session = await request(anonKey, '/auth/v1/token?grant_type=password', {
    method: 'POST', body: { email: u.email, password: u.password },
  });
  assert.equal(session.user.id, u.id);
  u.token = session.access_token;
}

async function setup() {
  const isolated = execFileSync('psql', [dbUrl, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c',
    "select not exists(select from public.platform_settings where key='functions_base_url' and coalesce(value #>> '{}','') <> '')"],
    { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(isolated, 't', 'The push-off acceptance stack requires an empty Functions transport URL');
  for (const who of ['customer_ar', 'customer_en', 'cook', 'driver_a', 'driver_b', 'ops', 'support_admin', 'refund_admin', 'kitchen_customer', 'schedule_customer', 'offer_customer', 'queue_customer', 'pickup_customer', 'pickup_driver_ar', 'pickup_driver_en', 'cap_customer']) {
    const email = who + '.' + attemptRun + '@order-handoff.example.test';
    const password = 'Qa1!' + randomBytes(20).toString('hex');
    const account = await request(adminKey, '/auth/v1/admin/users', {
      method: 'POST', body: { email, password, email_confirm: true },
    });
    assert.match(account.id, /^[0-9a-f-]{36}$/);
    users[who] = { email, password, id: account.id };
  }
  const variables = Object.entries(users).flatMap(([name, user]) => ['-v', name + '=' + user.id]);
  execFileSync('psql', [dbUrl, '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...variables,
    '-f', 'scripts/qa/order-handoff-fixtures.sql'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  for (const who of Object.keys(users)) await signIn(who);
}

const state = (who, id) => one(who, 'orders', { id: 'eq.' + id,
  select: 'id,short_code,status,payment_status,payment_method,total_egp,subtotal_egp,items,rider,assigned_driver_id,address_snapshot' });
const advance = (who, id, status) => rpc(who, 'advance_order_status', { p_order_id: id, p_new_status: status, p_note: null });
const respond = (who, assignment, accept, discard = false) => rpc(who, 'driver_respond', { p_assignment_id: assignment, p_accept: accept }, discard);

async function awaitOffer(who, driver, orderId) {
  const end = Date.now() + 95000;
  while (Date.now() < end) {
    const offers = await rows(who, 'order_assignments', { order_id: 'eq.' + orderId,
      driver_id: 'eq.' + driver, status: 'eq.offered', select: 'id,order_id,status,offer_expires_at' });
    assert.ok(offers.length <= 1, 'Only one pending offer per driver/order');
    if (offers[0]) return offers[0];
    await delay(900);
  }
  throw new Error(`Timed out waiting for an automatic offer to ${who}`);
}

async function runCase(locale) {
  const who = 'customer_' + locale;
  const address = locale === 'ar' ? fixture(6) : fixture(7);
  const addressKind = locale === 'ar' ? 'street' : 'hotel';
  const profile = await one(who, 'users', { id: 'eq.' + users[who].id, select: 'locale' });
  assert.equal(profile.locale, locale);
  const destination = await one(who, 'addresses', { id: 'eq.' + address, select: 'kind' });
  assert.equal(destination.kind, addressKind);
  await rpc(who, 'set_notification_prefs', { p_transactional: false, p_marketing: false, p_source: 'settings' });
  const prefs = await one(who, 'notification_prefs', { user_id: 'eq.' + users[who].id, select: 'transactional' });
  assert.equal(prefs.transactional, false);

  const notes = locale === 'ar' ? 'بدون: بصل\nالصوص لوحده' : 'No: Onion\nSauce on the side';
  const labels = { [large]: ['Size', 'Large'], [cheese]: ['Extras', 'Cheese'] };
  const cartLine = { item_id: meal, quantity: 2, modifier_option_ids: [large, cheese],
    expected_item_name: 'Handoff meal', expected_modifier_labels: labels,
    modifier_quantities: { [cheese]: 2 },
    expected_base_price_egp: 100, expected_modifier_prices: { [large]: 20, [cheese]: 30 }, notes };
  const expectedSubtotal = 2 * (100 + 20 + 2 * 15);
  const [prepared] = await rpc(who, 'prepare_cart', { p_restaurant_id: venue, p_cart: [cartLine] });
  assert.equal(prepared.subtotal_egp, expectedSubtotal);
  assert.equal(prepared.prepared_items[0].notes, notes);
  const [quote] = await rpc(who, 'quote_checkout', { p_restaurant_id: venue, p_address_id: address,
    p_subtotal_egp: expectedSubtotal, p_tip_egp: 0, p_promo_code: null });
  assert.equal(quote.below_minimum, false);
  assert.equal(quote.total_egp, expectedSubtotal + quote.delivery_fee_egp + quote.service_fee_egp + quote.small_order_fee_egp - quote.discount_egp);
  console.log(`PASS ${locale} menu and checkout quote`);
  const place = { p_restaurant_id: venue, p_address_id: address, p_cart: [cartLine], p_payment_method: 'cash_on_delivery',
    p_customer_phone: '+201000000000', p_idempotency_key: randomUUID(), p_expected_total_egp: quote.total_egp };
  await assert.rejects(rpc(who, 'place_order', { ...place, p_expected_total_egp: quote.total_egp + 1 }), /ORDER_PRICE_CHANGED/);
  await assert.rejects(rpc(who, 'place_order', { ...place, p_cart: [
    { ...cartLine, expected_modifier_labels: { ...labels, [cheese]: ['Extras', 'Feta'] } },
  ] }), /ORDER_SELECTION_CHANGED/);
  await rpc('cook', 'merchant_set_modifier_option_available', { p_option_id: cheese, p_available: false });
  try {
    await assert.rejects(rpc(who, 'place_order', place), /MODIFIER_UNAVAILABLE/);
  } finally {
    await rpc('cook', 'merchant_set_modifier_option_available', { p_option_id: cheese, p_available: true });
  }

  const [receipt] = await rpc(who, 'place_order', place);
  const id = receipt.id;
  assert.equal(receipt.total_egp, quote.total_egp);
  const [retry] = await rpc(who, 'place_order', place);
  assert.equal(retry.id, id);
  const kitchen = await state('cook', id);
  const [ticket] = kitchen.items;
  assert.equal(kitchen.items.length, 1);
  assert.equal(ticket.notes, notes);
  assert.equal(ticket.quantity, 2);
  assert.equal(ticket.lineTotalEgp, expectedSubtotal);
  const cheeseChoice = ticket.modifierChoices.find(c => c.optionId === cheese);
  assert.equal(cheeseChoice.quantity, 2);
  assert.equal(cheeseChoice.unitPriceDeltaEgp, 15);
  assert.equal(cheeseChoice.priceDeltaEgp, 30);
  assert.deepEqual(ticket.modifierChoices.map(c => c.optionId).sort(), [large, cheese].sort());
  assert.ok(!ticket.modifierChoices.some(c => c.optionId === onion));
  assert.ok(ticket.modifierChoices.every(c => c.modifierName && c.optionName));
  await advance('cook', id, 'accepted');
  console.log(`PASS ${locale} idempotent cash placement and exact kitchen ticket`);
  const offerA = await awaitOffer('driver_a', fixture(8), id);
  assert.equal((await state(who, id)).rider, null);
  await respond('driver_a', offerA.id, false);
  await respond('driver_a', offerA.id, false);
  const offerB = await awaitOffer('driver_b', fixture(9), id);
  assert.equal((await state(who, id)).rider, null);
  // Simulate a lost response body after B accepts. Use a fresh GoTrue session
  // to reconstruct the job through the same joined query as the driver route.
  await respond('driver_b', offerB.id, true, true);
  await signIn('driver_b');
  await respond('driver_b', offerB.id, true);
  const accepted = await one('driver_b', 'order_assignments', { order_id: 'eq.' + id,
    'drivers.profile_id': 'eq.' + users.driver_b.id, status: 'eq.accepted',
    select: 'driver_id,drivers!inner(profile_id),orders!inner(id,assigned_driver_id)' });
  assert.equal(accepted.orders.assigned_driver_id, fixture(9));
  assert.equal((await state(who, id)).rider.id, fixture(9));
  assert.equal((await state('ops', id)).assigned_driver_id, fixture(9));
  console.log(`PASS ${locale} automatic offer, reassignment and reconnect`);
  await advance('cook', id, 'preparing');
  await advance('cook', id, 'ready');
  const chatBodies = locale === 'ar'
    ? ['سأستلم الطلب عند المدخل.', 'أضفنا الصوص في علبة منفصلة.']
    : ['I will meet the driver at reception.', 'We packed the sauce separately.'];
  await rpc(who, 'send_order_message', { p_order_id: id, p_body: chatBodies[0] });
  await rpc('cook', 'send_order_message', { p_order_id: id, p_body: chatBodies[1] });
  const chat = await rows('driver_b', 'order_messages', {
    order_id: 'eq.' + id, select: 'sender_role,body', order: 'created_at.asc',
  });
  assert.deepEqual(chat, chatBodies.map((body, index) => ({
    body, sender_role: index === 0 ? 'customer' : 'merchant_staff',
  })));
  const interruption = { orderId: id, customer: who, rpc, advance, state, signIn };
  const pickup = await checkHandoffContact({ ...interruption, kind: 'restaurant_closed' });
  await advance('driver_b', id, 'picked_up');
  await advance('driver_b', id, 'out_for_delivery');
  assert.equal((await state(who, id)).status, 'out_for_delivery');
  const dropoff = await checkHandoffContact({ ...interruption, kind: 'customer_unreachable' });
  await advance('driver_b', id, 'delivered');
  const collect = { p_order_id: id, p_amount: quote.total_egp };
  await rpc('driver_b', 'mark_cod_collected', collect);
  await rpc('driver_b', 'mark_cod_collected', collect);
  const final = await state(who, id);
  assert.equal(final.status, 'delivered');
  assert.equal(final.payment_status, 'paid');
  assert.equal(final.payment_method, 'cash_on_delivery');
  assert.equal(final.total_egp, quote.total_egp);
  assert.deepEqual(final.items, kitchen.items);
  assert.equal(final.address_snapshot.kind, addressKind);
  // The disposable storage API receives one synthetic PNG from the actual
  // assigned driver's session. Lost receipt responses reuse the same object.
  const proofPath = users.driver_b.id + '/' + id + '-' + Date.now() + '.png';
  const proofRequest = { p_order_id: id, p_storage_path: proofPath };
  await assert.rejects(rpc('driver_b', 'confirm_uploaded_delivery_proof', proofRequest), /PROOF_UPLOAD_REQUIRED/);
  const stored = await fetch(new URL('/storage/v1/object/delivery-proof/' + proofPath, api), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { apikey: anonKey, Authorization: 'Bearer ' + users.driver_b.token, 'Content-Type': 'image/png', 'x-upsert': 'false' },
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+LkAAAAASUVORK5CYII=', 'base64'),
  });
  assert.ok(stored.ok, 'Assigned driver can upload private synthetic handoff evidence (' + stored.status + ')');
  await rpc('driver_b', 'confirm_uploaded_delivery_proof', proofRequest, true);
  const proofId = await rpc('driver_b', 'confirm_uploaded_delivery_proof', proofRequest);
  assert.match(proofId, /^[a-f0-9-]{36}$/);
  assert.equal(await rpc('driver_b', 'record_delivery_proof', proofRequest), proofId);
  const posted = await one('driver_b', 'driver_cash_ledger', { ref_order_id: 'eq.' + id, select: 'driver_id,delta_egp' });
  assert.equal(posted.driver_id, fixture(9));
  assert.equal(posted.delta_egp, final.total_egp);
  await one('driver_b', 'driver_earnings', { order_id: 'eq.' + id, select: 'order_id' });
  assert.equal((await rows(who, 'orders', { idempotency_key: 'eq.' + place.p_idempotency_key, select: 'id' })).length, 1);
  results.push({ locale, address: addressKind, orderId: id, chatBodies, subtotalEgp: expectedSubtotal, meals: 2, extraPortionsPerMeal: 2, handoffInterruptions: [pickup, dropoff], proofReceiptRecovered: true,
    totalEgp: final.total_egp, customerTracking: final.status, payment: final.payment_status,
    pushRequested: false, driverOffers: ['declined', 'accepted'], cashEntries: 1 });
  console.log(`PASS ${locale} ${addressKind}: a customized COD order reached one paid receipt`);
}

async function verifyHandoff() {
  const settings = stackSettings();
  api = new URL(settings.url);
  assert.ok(api.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(api.hostname) && api.port === '54321',
    'The handoff fixture only runs against the local Supabase CLI gateway on port 54321');
  assert.ok(settings.anon && settings.service, 'Local Supabase API keys required');
  anonKey = settings.anon;
  adminKey = settings.service;
  await setup();
  if (process.env.E2E_BROWSER_ACCOUNTS_PATH) {
    // Optional, ephemeral local browser handoff. It contains only synthetic
    // credentials and a public anon key. Never upload this file as evidence.
    writeFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, JSON.stringify({
      url: api.href, anonKey, users: Object.fromEntries(Object.entries(users).filter(([role]) => !['refund_admin','kitchen_customer','schedule_customer','offer_customer','cap_customer'].includes(role)).map(([role, u]) =>
        [role, { id: u.id, email: u.email, password: u.password }])),
    }), { mode: 0o600, flag: 'wx' });
  }
  for (const locale of ['ar', 'en']) await runCase(locale);
  const evidence = { scope: 'role-authenticated loopback Supabase HTTP; no device or hosted provider', results };
  if (process.env.E2E_EVIDENCE_PATH) writeFileSync(process.env.E2E_EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + '\n');
  if (process.env.E2E_HANDOFF_SCOPE === 'native-notifications') return;
  evidence.itemRecovery = await checkItemRecovery({ rpc, one, fixture });
  evidence.timedStock = await checkTimedStock({ rpc, rows, one, fixture, dbUrl });
  const chatOutput = execFileSync('deno', ['run','--allow-net=127.0.0.1:54321','--allow-env','--allow-run=psql','scripts/qa/order-chat-push.ts'], {
    cwd: root, encoding: 'utf8', stdio: ['pipe','pipe','inherit'],
    input: JSON.stringify({ url: api.origin, anon: anonKey, service: adminKey, orderId: results.find(r => r.locale === 'en').orderId,
      sessions: Object.fromEntries(['customer_en','cook','driver_b'].map(role => [role, users[role].token])),
      ids: Object.fromEntries(['customer_en','cook','driver_b'].map(role => [role, users[role].id])) }),
  });
  evidence.orderChat = JSON.parse(chatOutput.trim().split('\n').at(-1));
  console.log('PASS two signed chat messages, four deliveries to the edge, two distinct simulated Expo sends');
  const cardEvidence = execFileSync('deno', ['run','--allow-net=127.0.0.1:54321','--allow-env','--allow-run=psql','scripts/qa/order-card-refund.ts'], {
    cwd: root, encoding: 'utf8', stdio: ['pipe','pipe','inherit'],
    input: JSON.stringify({url: api.origin, anon: anonKey, service: adminKey, accounts: Object.fromEntries(
      ['customer_en','cook','refund_admin'].map(role => [role, {id:users[role].id,email:users[role].email,password:users[role].password}]))}),
  });
  evidence.cardRefund = JSON.parse(cardEvidence);
  console.log('PASS signed legacy card cancellation and one provider-simulated full refund');
  const failureMessages = [];
  for (const [key,check] of [['kitchenProgress',checkKitchenProgress],['scheduledDispatch',checkScheduledDispatch],['dispatchReceipts',checkDispatchReceipts],['newBuyerLimit',checkNewBuyerLimit],['cartKitchen',checkCartKitchen]]) {
    try {
      evidence[key] = await check({ rpc, one, rows, fixture, dbUrl, cookId:users.cook.id });
    } catch (error) {
      failureMessages.push(key + ' ' + error.message);
    }
  }
  if (process.env.E2E_EVIDENCE_PATH) writeFileSync(process.env.E2E_EVIDENCE_PATH, JSON.stringify(evidence, null, 2) + '\n');
  if (failureMessages.length) throw new Error(failureMessages.join('\n'));
}

verifyHandoff().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
