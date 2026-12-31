// Run against the disposable local Supabase CLI stack after its normal migrations.
// Admin access and local psql provision synthetic accounts/fixtures. Every order,
// ticket, offer and settlement below goes through a signed-in role's public API.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dbUrl = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const attemptRun = randomUUID();
const users = {};
let api, anonKey, adminKey;

function fixture(number) { return 'e2e10000-0000-4000-8000-' + String(number).padStart(12, '0'); }

function stackSettings() {
  // stdout contains credentials. Keep the buffer in process and never print it.
  const output = execFileSync('supabase', ['status', '-o', 'env', '--workdir', process.env.RUNNER_TEMP + '/handoff'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const fields = Object.fromEntries([...output.matchAll(/^(\w+)="([^"]*)"$/gm)].map(match => [match[1], match[2]]));
  return { url: fields.API_URL, anon: fields.ANON_KEY, service: fields.SERVICE_ROLE_KEY };
}

async function request(token, path, { method = 'GET', body, discardResponse = false } = {}) {
  const url = new URL(path, api);
  assert.equal(url.origin, api.origin);
  const response = await fetch(url, {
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
    "select to_regclass('private.local_staging_migrations') is not null and exists(select from public.restaurants where id='e2e00000-0000-4000-8000-000000000010' and slug='fixture-restaurant') and not exists(select from public.platform_settings where key='functions_base_url' and coalesce(value #>> '{}','') <> '')"],
    { cwd: root, encoding: 'utf8' }).trim();
  assert.equal(isolated, 't', 'The push-off acceptance stack requires an empty Functions transport URL');
  for (const who of ['customer_ar', 'customer_en', 'merchant_ar', 'merchant_en', 'driver_a', 'driver_b', 'ops', 'support_admin']) {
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
    '-f', 'scripts/qa/store-handoff-fixtures.sql'], { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
  for (const who of Object.keys(users)) await signIn(who);
}

const state = (who, id) => one(who, 'orders', { id: 'eq.' + id,
  select: 'id,vertical_id,restaurant_id,short_code,status,payment_status,payment_method,total_egp,subtotal_egp,items,rider,assigned_driver_id,address_snapshot' });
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

  const grocery = (locale === 'ar') !== (process.env.REVERSE_STORES === 'true');
  const vertical = grocery ? 'grocery' : 'pharmacy';
  const merchant = grocery ? 'merchant_ar' : 'merchant_en';
  const venue = fixture(grocery ? 1 : 11);
  const product = fixture(grocery ? 2 : 12);
  const other = grocery ? 'merchant_en' : 'merchant_ar';
  console.log('Checking public discovery for ' + vertical);
  let item;
  for (const role of ['guest', who]) {
    const shop = await one(role,'restaurants',{ id:'eq.'+venue, vertical_id:'eq.'+vertical, is_active:'eq.true',
      select:'id,vertical_id,is_open,accepts_cash' });
    assert.equal(shop.vertical_id, vertical);
    assert.ok(shop.is_open && shop.accepts_cash);
    const [hours] = await rpc(role,'get_restaurant_availability',{p_restaurant_ids:[venue]});
    assert.equal(hours.restaurant_id,venue);
    assert.equal(hours.reason,'open');
    const section = await one(role,'menu_sections',{ restaurant_id:'eq.'+venue, select:'id,name' });
    item = await one(role,'menu_items',{ restaurant_id:'eq.'+venue, section_id:'eq.'+section.id,
      id:'eq.'+product, select:'id,name,price_egp,is_available,requires_prescription' });
    assert.equal(item.is_available,true);
    assert.equal(item.requires_prescription,false);
    assert.equal(item.price_egp,vertical === 'grocery' ? 60 : 45);
  }
  console.log('PASS ' + vertical + ' visible, open and non-prescription for guest and buyer');
  const notes = locale === 'ar' ? 'عند الباب' : 'At reception';
  const cartLine = { item_id:item.id, quantity:2, modifier_option_ids:[], expected_item_name:item.name,
    expected_base_price_egp:item.price_egp, notes };
  const expectedSubtotal = item.price_egp * 2;
  const calculate = async () => {
    const [prepared] = await rpc(who,'prepare_cart',{p_restaurant_id:venue,p_cart:[cartLine]});
    assert.equal(prepared.restaurant_open,true);
    assert.equal(prepared.prepared_items[0].itemId,product);
    assert.equal(prepared.subtotal_egp,expectedSubtotal);
    assert.equal(prepared.prepared_items[0].notes,notes);
    const [quote] = await rpc(who,'quote_checkout',{p_restaurant_id:venue,p_address_id:address,
      p_subtotal_egp:expectedSubtotal,p_tip_egp:0,p_promo_code:null});
    assert.equal(quote.below_minimum,false);
    assert.equal(quote.total_egp,expectedSubtotal+quote.delivery_fee_egp+quote.service_fee_egp+quote.small_order_fee_egp-quote.discount_egp);
    return quote;
  };
  const first = await calculate();
  const place = { p_restaurant_id:venue,p_address_id:address,p_cart:[cartLine],p_payment_method:'cash_on_delivery',
    p_customer_phone:'+201000000000',p_idempotency_key:randomUUID(),p_expected_total_egp:first.total_egp };
  await assert.rejects(rpc(who,'place_order',{...place,p_expected_total_egp:first.total_egp+1}),/ORDER_PRICE_CHANGED/);
  const availability = available => rpc(merchant,'merchant_set_menu_item_available',{p_item_id:product,p_available:available});
  await availability(false);
  try {
    await assert.rejects(rpc(who,'place_order',place),/ITEM_UNAVAILABLE|ITEM_NOT_FOUND/);
  } finally { await availability(true); }
  assert.equal((await rows(who,'orders',{idempotency_key:'eq.'+place.p_idempotency_key,select:'id'})).length,0);
  const quote = await calculate();
  place.p_expected_total_egp = quote.total_egp;
  console.log('PASS ' + vertical + ' rejected stale price and sold-out stock, then re-quoted');
  const [receipt] = await rpc(who, 'place_order', place);
  const id = receipt.id;
  assert.equal(receipt.total_egp, quote.total_egp);
  const [retry] = await rpc(who, 'place_order', place);
  assert.equal(retry.id, id);
  const kitchen = await state(merchant, id);
  const [ticket] = kitchen.items;
  assert.equal(kitchen.items.length, 1);
  assert.equal(ticket.notes, notes);
  assert.equal(ticket.quantity, 2);
  assert.equal(ticket.lineTotalEgp, expectedSubtotal);
  assert.equal(ticket.itemId,product);
  assert.equal(kitchen.restaurant_id,venue);
  assert.equal(kitchen.vertical_id,vertical);
  assert.equal((await rows(other,'orders',{id:'eq.'+id,select:'id'})).length,0);
  await advance(merchant, id, 'accepted');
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
  await advance(merchant, id, 'preparing');
  await advance(merchant, id, 'ready');
  const chatBodies = locale === 'ar'
    ? ['سأستلم الطلب عند المدخل.', 'تم تجهيز الطلب.']
    : ['I will meet the driver at reception.', 'Your order is packed.'];
  const message = {p_order_id:id,p_body:chatBodies[0],p_client_id:randomUUID()};
  const original = await rpc(who,'send_order_message',message);
  assert.match(original.id,/^[a-f0-9-]{36}$/);
  assert.equal((await rpc(who,'send_order_message',message)).id,original.id);
  await rpc(merchant,'send_order_message',{p_order_id:id,p_body:chatBodies[1],p_client_id:randomUUID()});
  const chat = await rows('driver_b', 'order_messages', {
    order_id: 'eq.' + id, select: 'sender_role,body', order: 'created_at.asc',
  });
  assert.deepEqual(chat, chatBodies.map((body, index) => ({
    body, sender_role: index === 0 ? 'customer' : 'merchant_staff',
  })));
  await rpc('driver_b','mark_order_thread_read',{p_order_id:id});
  assert.equal(await rpc(merchant,'my_unread_message_count',{}),1);
  await rpc(merchant,'mark_order_thread_read',{p_order_id:id});
  assert.equal(await rpc(merchant,'my_unread_message_count',{}),0);
  console.log('PASS '+vertical+' chat retry, rider visibility and independent merchant reads');
  await advance('driver_b', id, 'picked_up');
  await advance('driver_b', id, 'out_for_delivery');
  assert.equal((await state(who, id)).status, 'out_for_delivery');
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
  const posted = await one('driver_b', 'driver_cash_ledger', { ref_order_id: 'eq.' + id, select: 'driver_id,delta_egp' });
  assert.equal(posted.driver_id, fixture(9));
  assert.equal(posted.delta_egp, final.total_egp);
  await one('driver_b', 'driver_earnings', { order_id: 'eq.' + id, select: 'order_id' });
  assert.equal((await rows(who, 'orders', { idempotency_key: 'eq.' + place.p_idempotency_key, select: 'id' })).length, 1);
  assert.equal(final.vertical_id,vertical);
  console.log('PASS ' + vertical + ' ' + locale + ' ' + addressKind + ' delivered, paid once and posted to rider cash ledger');
}

async function verifyHandoff() {
  assert.equal(process.env.GITHUB_ACTIONS, 'true');
  assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(process.env.GITHUB_REF, 'refs/heads/codex/qa-127-store-delivery');
  const settings = stackSettings();
  api = new URL(settings.url);
  assert.ok(api.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(api.hostname) && api.port === '54321',
    'The handoff fixture only runs against the local Supabase CLI gateway on port 54321');
  assert.ok(settings.anon && settings.service, 'Local Supabase API keys required');
  anonKey = settings.anon;
  adminKey = settings.service;
  await setup();
  users.guest = {token:anonKey};
  const failures = [];
  for (const locale of ['ar','en']) {
    try { await runCase(locale); }
    catch (error) { failures.push(locale + ': ' + error.message); }
  }
  if (failures.length) throw new Error(failures.join('\n'));
}

verifyHandoff().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
