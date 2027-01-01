// From a new shop to cash in the rider's ledger, on the disposable local stack:
// every approval step comes first, and nothing is switched on
// by hand. Each made-up shop is signed up by an admin, filled by its owner,
// reviewed, approved in early access, approved again once its service is public,
// and opened by its owner. Then each service delivers one street and one hotel
// order, one in Arabic and one in English. Every step of an order goes through a
// signed-in person's public API, and riders get their offers from the real sweep.
// The order steps follow store-handoff.mjs on codex/qa-127-store-delivery (0a6432c),
// which inserts its shops already approved.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { account, anon, API, call, rpc, sql, withAuthenticator } from './service-approval-lib.mjs';

let checks = 0;
const step = text => console.log(`ok ${++checks}  ${text}`);
const HOTEL = 'e2e00000-0000-4000-8000-000000000002';
const guest = { token: anon };
const rows = async (who, table, filter) => {
  const reply = await fetch(`${API}/rest/v1/${table}?${new URLSearchParams(filter)}`, { headers: { apikey: anon, authorization: `Bearer ${who.token}` }, signal: AbortSignal.timeout(15_000) });
  const body = await reply.json();
  if (!reply.ok) throw new Error(`${table}: ${body.message}`);
  return body;
};
const one = async (who, table, filter) => { const found = await rows(who, table, filter); assert.equal(found.length, 1, `one ${table} row`); return found[0]; };
const advance = (who, id, status) => rpc(who, 'advance_order_status', { p_order_id: id, p_new_status: status, p_note: null });
const signInAgain = async who => { who.token = (await call(anon, '/auth/v1/token?grant_type=password', { email: who.email, password: who.password })).access_token; };

assert.equal(sql(`select coalesce((select value#>>'{}' from public.platform_settings where key='functions_base_url'),'')`), '', 'no message can leave this stack');
const before = {
  verticals: sql(`select string_agg(format('update public.verticals set launch_stage=%L,is_active=%L where id=%L',launch_stage,is_active,id),';') from public.verticals`),
  dispatch: sql(`select value from public.platform_settings where key='dispatch_mode'`),
  riders: sql(`with off as (update public.drivers set is_active=false where is_active returning id) select string_agg(quote_literal(id),',') from off`),
};
const boss = await account('boss');
sql(`update public.users set role='admin' where id='${boss.id}';
  insert into private.platform_operator_capabilities(user_id,capability,status,granted_by,granted_at,reason) values('${boss.id}','expansion_launch_manager','active','${boss.id}',now(),'made-up launch manager')`);
sql(`insert into private.platform_owners(user_id) values('${boss.id}')`);
await withAuthenticator(boss);
const stage = (service, to, on = true) => rpc(boss, 'set_vertical_launch_stage', { p_vertical_id: service, p_stage: to, p_is_active: on, p_reason: 'made-up launch on a disposable stack' });
const approve = id => rpc(boss, 'approve_restaurant', { p_restaurant_id: id, p_decision: 'approve', p_reason: null });
const row = id => sql(`select onboarding_status||' '||is_active||' '||is_open from public.restaurants where id='${id}'`);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** The whole way a real shop goes. Returns it public, approved and opened by its owner. */
async function shop(service, papers, kind, product, price, lng) {
  const owner = await account(`${service}-owner`);
  const name = `Made-up ${service} ${randomUUID().slice(0, 8)}`;
  const id = await rpc(boss, 'admin_onboard_shop_on_the_spot', { p_vertical_id: service, p_owner_profile_id: owner.id, p_owner_role: 'owner', p_proof_reference: 'Met at the counter', p_name: name,
    p_phone: '01000000000', p_zone: 'naama', p_address: 'Behind the made-up market' });
  await signInAgain(owner);
  await rpc(owner, 'accept_partner_terms', { p_restaurant_id: id, p_terms_version: '2026-12-30-merchant-v2' });
  await rpc(owner, 'submit_partner_payout', { p_restaurant_id: id, p_holder: 'Made-up Owner', p_wallet: '01000000000' });
  await rpc(owner, 'set_restaurant_location', { p_restaurant_id: id, p_lat: 27.9107, p_lng: lng });
  await rpc(owner, 'import_merchant_menu', { p_restaurant_id: id, p_rows: [[product, price], ['Made-up tablets', 90]].map(([item_name, price_egp]) => (
    { section_name: 'Shelf', item_name, description: '', price_egp, image: '', flags: [], is_available: true })) });
  for (const type of papers) {
    const path = `${owner.id}/restaurant-${type}-${Date.now()}.png`;
    await call(owner.token, `/storage/v1/object/kyc/${path}`, PNG, 'POST', 'image/png');
    const sent = await fetch(`${API}/rest/v1/kyc_documents`, { method: 'POST', headers: { apikey: anon, authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ subject_type: 'restaurant', subject_id: id, doc_type: type, storage_path: path }) });
    assert.ok(sent.ok);
    await rpc(boss, 'review_kyc_document', { p_document_id: sql(`select id from public.kyc_documents where storage_path='${path}'`), p_approve: true, p_note: null });
  }
  if (service === 'pharmacy') {
    const { licence_document_id } = await rpc(boss, 'admin_launch_checklist', { p_restaurant_id: id });
    await rpc(boss, 'admin_sign_off_pharmacy', { p_restaurant_id: id, p_reference: 'Folder 1, checked in person', p_licence_document_id: licence_document_id });
  }
  const listed = await rpc(boss, 'admin_shop_products', { p_restaurant_id: id });
  const item = listed.find(p => p.name === product), hidden = listed.find(p => p.name === 'Made-up tablets');
  assert.deepEqual([item.on_sale, hidden.on_sale], [false, false]);
  await assert.rejects(approve(id), /MENU_EMPTY/);
  await rpc(boss, 'admin_review_products', { p_restaurant_id: id, p_products: [{ id: item.id, version: item.version }], p_category: kind });
  await rpc(owner, 'merchant_set_menu_item_available', { p_item_id: item.id, p_available: true });
  await approve(id);
  assert.equal(row(id), 'approved true false');
  // Going public ends the early-access approval, so the shop is approved again.
  await stage(service, 'public');
  assert.equal(row(id), 'submitted false false');
  assert.deepEqual(await rows(guest, 'restaurants', { id: `eq.${id}`, select: 'id' }), []);
  await approve(id);
  const [open] = await call(owner.token, `/rest/v1/restaurants?id=eq.${id}&select=is_open`, { is_open: true }, 'PATCH');
  assert.equal(open.is_open, true);
  step(`${service}: signed up, filled, reviewed and approved the real way, approved again for the public, and opened by its owner`);
  return { service, id, owner, item: item.id, hidden: hidden.id, price, lng };
}

async function rider(name, lng) {
  const person = await account(name);
  sql(`update public.users set role='driver' where id='${person.id}'`);
  person.driver = sql(`insert into public.drivers(profile_id,name,phone,is_active,is_verified,home_zone) values('${person.id}','Made-up ${name}','01000000000',true,false,'naama') returning id`);
  for (const type of ['national_id', 'driving_license', 'vehicle_reg']) {
    const file = `${person.id}/driver-${type}-1.png`;
    sql(`insert into storage.objects(bucket_id,name) values('kyc','${file}'); insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status,reviewed_by) values('driver','${person.driver}','${type}','${file}','approved','${boss.id}')`);
  }
  sql(`update public.drivers set is_verified=true where id='${person.driver}'`);
  person.online = () => sql(`update public.drivers set status='online',current_geo=st_setsrid(st_makepoint(${lng},27.9107),4326)::geography,last_ping_at=now() where id='${person.driver}'`);
  await signInAgain(person);
  return person;
}

async function offer(who, order) {
  for (const end = Date.now() + 95_000; Date.now() < end; await delay(700)) {
    const offers = await rows(who, 'order_assignments', { order_id: `eq.${order}`, driver_id: `eq.${who.driver}`, status: 'eq.offered', select: 'id' });
    assert.ok(offers.length <= 1);
    if (offers[0]) return offers[0].id;
  }
  throw new Error('no automatic offer came');
}

async function deliver(store, other, [first, second], locale, kind) {
  const label = `${store.service}, ${locale === 'ar' ? 'Arabic' : 'English'}, ${kind}`;
  const buyer = await account(`buyer-${locale}`);
  const phone = `+2010${String(randomBytes(4).readUInt32BE() % 1e8).padStart(8, '0')}`;
  const at = `st_setsrid(st_makepoint(${store.lng + 0.0005},27.9105),4326)::geography`;
  const address = sql(`update public.users set locale='${locale}' where id='${buyer.id}'; insert into public.addresses(id,user_id,kind,label,${kind === 'hotel' ? 'hotel_id,hotel_name,room_number,handoff' : 'street_text,building'},geo)
    values(gen_random_uuid(),'${buyer.id}','${kind}','${locale === 'ar' ? 'البيت' : 'Home'}',${kind === 'hotel' ? `'${HOTEL}','Fixture Hotel','101','reception'` : `'شارع السلام','12'`},${at}) returning id`);
  const fee = Number(sql(`select f.base_fee from public.addresses a join public.delivery_fee_rules f on f.zone_id=public.resolve_zone_nearest(a.geo) and f.vertical_id='food' where a.id='${address}'`));
  assert.ok(fee > 0);
  let item;
  for (const who of [guest, buyer]) {
    const seen = await one(who, 'restaurants', { id: `eq.${store.id}`, select: 'vertical_id,is_open,accepts_cash' });
    assert.deepEqual(seen, { vertical_id: store.service, is_open: true, accepts_cash: true });
    assert.equal((await rpc(who, 'get_restaurant_availability', { p_restaurant_ids: [store.id] }))[0].reason, 'open');
    [item] = await rows(who, 'menu_items', { restaurant_id: `eq.${store.id}`, select: 'id,name,price_egp,requires_prescription' });
    assert.deepEqual([item.id, item.requires_prescription], [store.item, false]);
    assert.deepEqual(await rows(who, 'menu_items', { id: `eq.${store.hidden}`, select: 'id' }), [], 'the unreviewed product shows to nobody');
  }
  const notes = locale === 'ar' ? 'عند الباب' : 'At reception';
  const line = (id, name, price) => ({ item_id: id, quantity: 2, modifier_option_ids: [], expected_item_name: name, expected_base_price_egp: price, notes });
  const cart = [line(item.id, item.name, item.price_egp)], subtotal = item.price_egp * 2;
  const quote = async () => {
    const [ready] = await rpc(buyer, 'prepare_cart', { p_restaurant_id: store.id, p_cart: cart });
    assert.deepEqual([ready.restaurant_open, ready.prepared_items[0].itemId, ready.subtotal_egp], [true, store.item, subtotal]);
    const [q] = await rpc(buyer, 'quote_checkout', { p_restaurant_id: store.id, p_address_id: address, p_subtotal_egp: subtotal, p_tip_egp: 0, p_promo_code: null });
    assert.equal(q.delivery_fee_egp, fee);
    assert.equal(q.total_egp, subtotal + q.delivery_fee_egp + q.service_fee_egp + q.small_order_fee_egp - q.discount_egp);
    return q.total_egp;
  };
  const stale = await quote();
  const place = { p_restaurant_id: store.id, p_address_id: address, p_cart: cart, p_payment_method: 'cash_on_delivery', p_customer_phone: phone, p_idempotency_key: randomUUID(), p_expected_total_egp: stale };
  await assert.rejects(rpc(buyer, 'place_order', { ...place, p_expected_total_egp: stale + 1 }), /ORDER_PRICE_CHANGED/);
  await assert.rejects(rpc(buyer, 'place_order', { ...place, p_cart: [line(store.hidden, 'Made-up tablets', 90)], p_expected_total_egp: stale }), /ITEM_UNAVAILABLE|ITEM_NOT_FOUND/);
  await rpc(store.owner, 'merchant_set_menu_item_available', { p_item_id: store.item, p_available: false });
  await assert.rejects(rpc(buyer, 'place_order', place), /ITEM_UNAVAILABLE|ITEM_NOT_FOUND/);
  await rpc(store.owner, 'merchant_set_menu_item_available', { p_item_id: store.item, p_available: true });
  const total = place.p_expected_total_egp = await quote();
  const [receipt] = await rpc(buyer, 'place_order', place);
  const id = receipt.id;
  assert.equal((await rpc(buyer, 'place_order', place))[0].id, id, 'a second tap places nothing new');
  const order = who => one(who, 'orders', { id: `eq.${id}`, select: 'vertical_id,restaurant_id,status,payment_status,total_egp,items,rider,assigned_driver_id,address_snapshot' });
  const ticket = await order(store.owner);
  assert.deepEqual([ticket.vertical_id, ticket.restaurant_id, ticket.items.length, ticket.items[0].itemId, ticket.items[0].quantity, ticket.items[0].notes], [store.service, store.id, 1, store.item, 2, notes]);
  assert.deepEqual(await rows(other.owner, 'orders', { id: `eq.${id}`, select: 'id' }), [], 'the other shop sees nothing');
  // Both shops are in range. Have this shop's riders ready before a sweep can
  // pick someone from the other team for the newly accepted order.
  for (const one of [first, second]) one.online();
  await advance(store.owner, id, 'accepted');
  const declined = await offer(first, id);
  await rpc(first, 'driver_respond', { p_assignment_id: declined, p_accept: false });
  const taken = await offer(second, id);
  assert.equal((await order(buyer)).rider, null);
  await rpc(second, 'driver_respond', { p_assignment_id: taken, p_accept: true });
  // The answer got lost: the rider signs in again and taps once more.
  await signInAgain(second);
  await rpc(second, 'driver_respond', { p_assignment_id: taken, p_accept: true });
  assert.deepEqual([(await order(buyer)).rider.id, (await order(boss)).assigned_driver_id], [second.driver, second.driver]);
  await advance(store.owner, id, 'preparing');
  await advance(store.owner, id, 'ready');

  const words = locale === 'ar' ? ['سأستلم الطلب عند المدخل.', 'تم تجهيز الطلب.'] : ['I will meet the driver at reception.', 'Your order is packed.'];
  const message = { p_order_id: id, p_body: words[0], p_client_id: randomUUID() };
  const sent = await rpc(buyer, 'send_order_message', message);
  assert.equal((await rpc(buyer, 'send_order_message', message)).id, sent.id);
  await rpc(store.owner, 'send_order_message', { p_order_id: id, p_body: words[1], p_client_id: randomUUID() });
  assert.deepEqual(await rows(second, 'order_messages', { order_id: `eq.${id}`, select: 'sender_role,body', order: 'created_at.asc' }),
    [{ sender_role: 'customer', body: words[0] }, { sender_role: 'merchant_staff', body: words[1] }]);
  assert.deepEqual(await rows(other.owner, 'order_messages', { order_id: `eq.${id}`, select: 'body' }), []);
  await rpc(second, 'mark_order_thread_read', { p_order_id: id });
  assert.equal(await rpc(store.owner, 'my_unread_message_count'), 1);
  await rpc(store.owner, 'mark_order_thread_read', { p_order_id: id });
  assert.equal(await rpc(store.owner, 'my_unread_message_count'), 0);

  for (const next of ['picked_up', 'out_for_delivery', 'delivered']) await advance(second, id, next);
  for (let tap = 0; tap < 2; tap++) await rpc(second, 'mark_cod_collected', { p_order_id: id, p_amount: total });
  const done = await order(buyer);
  assert.deepEqual([done.status, done.payment_status, done.total_egp, done.address_snapshot.kind], ['delivered', 'paid', total, kind]);
  assert.deepEqual(done.items, ticket.items);
  assert.deepEqual(await one(second, 'driver_cash_ledger', { ref_order_id: `eq.${id}`, select: 'driver_id,delta_egp' }), { driver_id: second.driver, delta_egp: total });
  await one(second, 'driver_earnings', { order_id: `eq.${id}`, select: 'order_id' });
  assert.equal((await rows(buyer, 'orders', { select: 'id' })).length, 1);
  step(`${label}: public checkout with Food’s EGP ${fee} fee for the area, declined and accepted offers, chat, delivery, and the cash booked once`);
}

// Same disposable stack, real public quote and checkout, private desk actions
// and normal delivery. No restaurant account, signed terms or merchant payout.
async function purchaseDelivery(courier) {
  const branch = '8881c5bb-3e17-570f-8d4f-f96957e626d7';
  const buyer = await account('purchase-buyer');
  const item = randomUUID(), address = randomUUID();
  const pin = 'st_setsrid(st_makepoint(34.3305,27.9107),4326)::geography';
  sql(`insert into public.restaurants(id,slug,name,cover_image,zone,geo,address,vertical_id,merchant_type,
       is_active,is_open,onboarding_status,accepts_cash,accepts_card,commission_pct)
    values('${branch}','pizza-hut-naama-bay','Independent fixture','','naama',${pin},'Test counter',
      'food','third_party',false,false,'draft',true,false,0);
    insert into public.menu_sections(id,restaurant_id,name) values('${branch}','${branch}','Food');
    insert into public.menu_items(id,restaurant_id,section_id,name,price_egp,is_available)
      values('${item}','${branch}','${branch}','Test pizza',143,false);
    insert into private.purchase_branches(restaurant_id,slug,name,zone,address,geo)
      select id,slug,name,zone,address,geo from public.restaurants where id='${branch}';
    insert into private.purchase_prices(item_id,restaurant_id,base_egp) values('${item}','${branch}',143.06);
    update public.menu_items set is_available=true,price_egp=(select sale_egp from private.purchase_prices where item_id='${item}') where id='${item}';
    update public.restaurants set is_active=true where id='${branch}';
    insert into public.addresses(id,user_id,kind,label,street_text,building,geo)
      values('${address}','${buyer.id}','street','Home','Test street','12',st_setsrid(st_makepoint(34.331,27.9105),4326)::geography);
    update public.drivers set status='offline' where is_active and id<>'${courier.driver}';`);
  assert.equal((await one(guest, 'menu_items', { id: `eq.${item}`, select: 'price_egp' })).price_egp, 157);
  assert.equal((await one(guest, 'restaurants', { id: `eq.${branch}`, select: 'is_open' })).is_open, false);
  await assert.rejects(rpc(buyer, 'independent_purchase_desk'));
  courier.online();
  const shop = { p_restaurant_id: branch };
  await rpc(boss, 'set_purchase_shift', { ...shop, p_open: true });
  const [quote] = await rpc(buyer, 'quote_checkout', { ...shop, p_address_id: address,
    p_subtotal_egp: 157, p_tip_egp: 0, p_promo_code: null });
  const [ticket] = await rpc(buyer, 'place_order', { ...shop, p_address_id: address,
    p_cart: [{ item_id: item, quantity: 1, modifier_option_ids: [], expected_item_name: 'Test pizza', expected_base_price_egp: 157 }],
    p_payment_method: 'cash_on_delivery', p_customer_phone: '+2010' + String(randomBytes(4).readUInt32BE() % 1e8).padStart(8, '0'),
    p_idempotency_key: randomUUID(), p_expected_total_egp: quote.total_egp });
  const id = ticket.id;
  const action = (p_action, extra = {}) => rpc(boss, 'advance_purchase', { p_order_id: id, p_action, ...extra });
  await assert.rejects(advance(boss, id, 'accepted'), /purchase desk/i);
  await action('claim');
  await assert.rejects(action('ready'), /receipt/i);
  sql('select public.dispatch_sweep()');
  assert.equal(sql(`select count(*) from public.order_assignments where order_id='${id}'`), '0');
  const receipt = { p_cost_egp: 143.06, p_receipt_ref: 'only-in-private-ledger' };
  await action('purchase', receipt);
  await action('purchase', receipt);
  const selected = await offer(courier, id);
  await rpc(courier, 'driver_respond', { p_assignment_id: selected, p_accept: true });
  await action('ready');
  for (const next of ['picked_up', 'out_for_delivery', 'delivered']) await advance(courier, id, next);
  await rpc(courier, 'mark_cod_collected', { p_order_id: id, p_amount: quote.total_egp });
  const record = (await rpc(boss, 'independent_purchase_desk')).orders.find(o => o.id === id);
  assert.deepEqual([record.status, record.subtotal_egp, record.cost_egp], ['delivered', 157, 143.06]);
  assert.equal(sql(`select driver_ready and independent_purchase and not merchant_ready and merchant_due is null
      from private.settlement_orders where order_id='${id}'`), 't');
  assert.equal(sql(`select count(*) from public.order_status_events where order_id='${id}' and note like '%only-in-private-ledger%'`), '0');
  await rpc(boss, 'set_purchase_shift', { ...shop, p_open: false });
  step('independent purchase with one markup, one receipt, rider paid and no restaurant payable');
}

try {
  // Open orders that other checks left on this stack would take these riders.
  sql(`update public.orders set status='cancelled' where status in ('placed','accepted','preparing','ready','picked_up','out_for_delivery');
    delete from private.service_paper_decisions; delete from public.delivery_fee_rules where vertical_id in ('grocery','pharmacy');
    update public.verticals set launch_stage='private',is_active=true where id in ('grocery','pharmacy');
    insert into public.delivery_fee_rules(zone_id,vertical_id,base_fee,per_km_fee,min_fee,free_over)
      select f.zone_id,v,f.base_fee,0,0,null from public.delivery_fee_rules f join public.zones z on z.id=f.zone_id and z.is_active,
        unnest(array['grocery','pharmacy']) v where f.vertical_id='food';
    update public.platform_settings set value='"auto"' where key='dispatch_mode'`);
  const papers = ['pharmacy_license', 'pharmacist_license'];
  await rpc(boss, 'admin_decide_service_papers', { p_vertical_id: 'grocery', p_required_docs: [] });
  await rpc(boss, 'admin_decide_service_papers', { p_vertical_id: 'pharmacy', p_required_docs: papers });
  const grocery = await shop('grocery', [], 'food_drink', 'Rice 1 kg', 60, 34.3305);
  const pharmacy = await shop('pharmacy', papers, 'personal_care', 'Soap', 45, 34.3005);
  // Food's flat fee in every area, whatever the basket.
  const areas = sql(`select z.id||' '||st_x(z.centroid::geometry)||' '||st_y(z.centroid::geometry)||' '||f.base_fee from public.zones z join public.delivery_fee_rules f on f.zone_id=z.id and f.vertical_id='food' where z.is_active order by 1`).split('\n').map(line => line.split(' '));
  const visitor = await account('visitor');
  for (const { id } of [grocery, pharmacy]) for (const [area, x, y, amount] of areas) for (const basket of [0, 100_000])
    assert.equal(await rpc(visitor, 'quote_delivery_fee', { p_restaurant_id: id, p_dropoff: `SRID=4326;POINT(${x} ${y})`, p_subtotal: basket }), Number(amount), area);
  step(`both services: Food’s flat fee in all ${areas.length} areas (${[...new Set(areas.map(area => Number(area[3])))].sort((a, b) => a - b).join(', ')} EGP), with nothing free over a large basket`);
  // Each shop has its own two riders beside it, so both services run at once.
  const team = async (name, lng) => [await rider(`${name}-first`, lng), await rider(`${name}-second`, lng + 0.0002)];
  const teams = [await team('grocery', grocery.lng), await team('pharmacy', pharmacy.lng)];
  const outcomes = await Promise.allSettled([[grocery, pharmacy, teams[0]], [pharmacy, grocery, teams[1]]].map(async ([store, other, riders], n) => {
    await deliver(store, other, riders, n ? 'en' : 'ar', n ? 'hotel' : 'street');
    await deliver(store, other, riders, n ? 'ar' : 'en', n ? 'street' : 'hotel');
  }));
  const failed = outcomes.filter(o => o.status === 'rejected');
  if (failed.length) throw failed[0].reason;
  await purchaseDelivery(teams[0][0]);
} finally {
  sql(`delete from private.platform_owners where user_id='${boss.id}'; update public.restaurants set is_active=false where vertical_id in ('grocery','pharmacy') and is_active;
    delete from public.delivery_fee_rules where vertical_id in ('grocery','pharmacy'); delete from private.service_paper_decisions;
    update public.drivers set is_active=false,is_verified=false,status='offline' where name like 'Made-up %-first' or name like 'Made-up %-second';
    ${before.riders && `update public.drivers set is_active=true where id in (${before.riders});`}
    update public.platform_settings set value='${before.dispatch}' where key='dispatch_mode'; ${before.verticals}`);
}
console.log(`PASS ${checks} checks from sign-up to cash, simulated on the disposable stack`);
