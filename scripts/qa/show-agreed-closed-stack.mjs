// Showing an agreed restaurant as closed before its owner signed up, and the two
// ways its owner takes over, against a real local Supabase with made-up people.
// Refuses anything but this computer.
//
//   bash scripts/staging-local-up.sh, with authenticator codes on, then
//   STACK_DIR=<stack> node scripts/qa/show-agreed-closed-stack.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { account, anon, call, rpc, service, sql, withAuthenticator } from './service-approval-lib.mjs';

const run = randomUUID().slice(0, 6);
const zone = sql("select id from public.zones where is_active and id='naama'") || sql('select id from public.zones where is_active order by id limit 1');
const TERMS = '2026-12-31-merchant-v3';
sql(`insert into public.platform_settings(key,value) values('restaurant_papers_required','false'),('scheduled_orders_enabled','true') on conflict (key) do update set value=excluded.value`);

const boss = await account('boss'); sql(`update public.users set role='admin' where id='${boss.id}'`); await withAuthenticator(boss);
const buyer = await account('buyer');
sql(`update public.users set created_at=now()-interval '7 days' where id='${buyer.id}'`);
const address = sql(`insert into public.addresses(user_id,kind,label,street_text,building,geo) values('${buyer.id}','street','Home','Peace Road','12','SRID=4326;POINT(34.3310 27.9105)') returning id`);

let n = 0;
/** One of our own listings, as an import or the team leaves it. */
const listing = (name, { status = 'live', geo = "'SRID=4326;POINT(34.3305 27.9107)'", dishes = [120, 90, 200], madeUp = 2, type = 'third_party' } = {}) => {
  const id = sql(`insert into public.restaurants(slug,name,cover_image,zone,geo,vertical_id,merchant_type,fulfillment_type,accepts_cash,min_order_egp,onboarding_status,commission_pct,is_active,is_open)
    values('sc-${run}-${n++}','${name} ${run}','','${zone}',${geo},'food','${type}','platform',true,50,'${status}',15,false,false) returning id`);
  const section = sql(`insert into public.menu_sections(restaurant_id,name) values('${id}','Mains') returning id`);
  for (const [i, price] of dishes.entries()) sql(`insert into public.menu_items(restaurant_id,section_id,name,price_egp) values('${id}','${section}','Dish ${i}',${price})`);
  // What the June import wrote, switched off when the real menu came.
  for (let i = 0; i < madeUp; i++) sql(`insert into public.menu_items(restaurant_id,section_id,name,price_egp,is_available,created_at) values('${id}','${section}','Made up ${i}',80,false,'2026-06-27')`);
  return id;
};
const state = id => JSON.parse(sql(`select json_build_array(is_active,is_open,onboarding_status) from public.restaurants where id='${id}'`));
const show = (id, dishes = 3, who = boss, note = 'Agreed with the owner by phone') => rpc(who, 'admin_show_restaurant_closed', { p_restaurant_id: id, p_dishes: dishes, p_note: note });
const info = id => rpc(boss, 'admin_shown_closed_state', { p_restaurant_id: id });
const listed = id => sql(`select count(*) from private.shown_closed where restaurant_id='${id}'`) === '1';
const fails = (work, message) => assert.rejects(work, e => e.message.includes(message) || assert.fail(`${message}, not ${e.message}`));
const order = (id, more = {}) => rpc(buyer, 'place_order', {
  p_restaurant_id: id, p_address_id: address, p_payment_method: 'cash_on_delivery',
  p_cart: [{ item_id: sql(`select id from public.menu_items where restaurant_id='${id}' and is_available order by name limit 1`), quantity: 1, modifier_option_ids: [] }], ...more,
});
const tomorrow = () => new Date(Math.ceil((Date.now() + 20 * 3600_000) / 900_000) * 900_000).toISOString();
const openFor = (who, id) => call(who.token, `/rest/v1/restaurants?id=eq.${id}&select=id`, { is_open: true }, 'PATCH');
/** The editor's Save, with Visible and Open as given. */
const save = async (id, visible, open) => {
  const r = (await rpc(boss, 'admin_restaurant_editor_list')).find(x => x.id === id);
  const keys = ['name', 'description', 'cuisines', 'cuisine_label', 'cover_image', 'logo', 'zone', 'prep_time_low', 'prep_time_high', 'delivery_fee_egp', 'min_order_egp', 'tourist_safe', 'is_open_24h', 'promo'];
  return rpc(boss, 'admin_update_restaurant_details', { p_id: id, ...Object.fromEntries(keys.map(k => [`p_${k}`, r[k]])), p_is_open: open, p_is_active: visible });
};
const login = async who => { who.token = (await call(anon, '/auth/v1/token?grant_type=password', { email: who.email, password: who.password })).access_token; return who; };
const payout = { p_holder: 'Fixture Owner', p_bank_name: null, p_iban: null };
let wallets = Number(String(Date.now()).slice(-6));
const wallet = () => `0110${String(wallets++ % 10_000_000).padStart(7, '0')}`;
/** What customers can and can't do while it is shown like this. */
const closedToEveryone = async id => {
  await fails(order(id), 'MERCHANT_CLOSED');
  await fails(order(id, { p_scheduled_for: tomorrow() }), 'MERCHANT_CLOSED');
  const [slot] = await rpc(buyer, 'get_restaurant_availability_slots', { p_restaurant_id: id, p_times: [tomorrow()] }).catch(() => [{ is_open: false }]);
  assert.equal(slot?.is_open ?? false, false);
  await fails(openFor(boss, id), 'APPROVAL_REQUIRED');
  await fails(save(id, true, true), 'APPROVAL_REQUIRED');
  await save(id, true, false); // saving the editor leaves it as it is
  assert.deepEqual([state(id).slice(0, 2), listed(id)], [[true, false], true]);
  assert.throws(() => sql(`update public.restaurants set is_open=true where id='${id}'`), /APPROVAL_REQUIRED/);
  assert.equal(sql(`select count(*) from public.orders where restaurant_id='${id}'`), '0');
};
let passed = 0;
const check = async (name, work) => { await work(); passed++; console.log(`ok ${name}`); };

await check('only an admin can show one, and only with the menu they saw and a note', async () => {
  const id = listing('Agreed Grill');
  const nocode = { ...boss, token: (await call(anon, '/auth/v1/token?grant_type=password', { email: boss.email, password: boss.password })).access_token };
  await fails(show(id, 3, buyer), 'NOT_AUTHORIZED'); await fails(show(id, 3, nocode), 'MFA_REQUIRED');
  await assert.rejects(call(anon, '/rest/v1/rpc/admin_show_restaurant_closed', { p_restaurant_id: id, p_dishes: 3, p_note: 'Agreed by phone' }));
  await fails(rpc(buyer, 'admin_shown_closed_state', { p_restaurant_id: id }), 'NOT_AUTHORIZED');
  await fails(show(id, 2), 'MENU_CHANGED'); await fails(show(id, null), 'MENU_CHANGED');
  await fails(show(id, 3, boss, 'yes'), 'NOTE_REQUIRED'); await fails(show(id, 3, boss, null), 'NOTE_REQUIRED');
  await fails(show(randomUUID()), 'RESTAURANT_NOT_FOUND');
  // The ordinary switch still asks for the owner first.
  await fails(save(id, true, false), 'MERCHANT_LOGIN_REQUIRED');
  assert.throws(() => sql(`update public.restaurants set is_active=true where id='${id}'`), /AUTH_REQUIRED/);
  await assert.rejects(call(boss.token, '/rest/v1/shown_closed', { restaurant_id: id }));
  assert.deepEqual([state(id), listed(id)], [[false, false, 'live'], false]);
});

await check('a made-up menu, a test, a branch, a store or an unfinished listing is refused', async () => {
  const refuse = async (id, code, dishes = 3) => {
    assert.ok((await info(id)).blockers.includes(code), `${code} in ${JSON.stringify((await info(id)).blockers)}`);
    await fails(show(id, dishes), ''); assert.deepEqual([state(id)[0], listed(id)], [false, false]);
  };
  const june = listing('June Listing'); sql(`update public.menu_items set is_available=true where restaurant_id='${june}' and name='Made up 0'`);
  await refuse(june, 'MENU_GENERATED', 4);
  await refuse(listing('No Menu', { dishes: [] }), 'MENU_EMPTY', 0);
  await refuse(listing('No Pin', { geo: 'null' }), 'LOCATION_REQUIRED');
  await refuse(listing('Demo Kitchen'), 'TEST_LISTING');
  await refuse(listing('Refused Grill', { status: 'rejected' }), 'APPLICATION_REJECTED');
  await refuse(listing('Own Kitchen', { type: 'own_brand' }), 'NOT_A_PARTNER_RESTAURANT');
  const branch = listing('Branch'); // the real branch ids are fixed, so this one is only looked at
  assert.equal(sql(`select 'NOT_A_PARTNER_RESTAURANT'=any(private.show_closed_blockers(r)) from public.restaurants r where id='${branch}'`), 'f');
  const gone = listing('Gone Grill'); sql(`insert into private.removed_partners(kind,record_id,removed_by) values('restaurant','${gone}','${boss.id}')`);
  await refuse(gone, 'RESTAURANT_REMOVED');
});

const grill = listing('Harbour Grill');
await check('customers see it closed with its real menu, and nobody can order or open it', async () => {
  sql(`insert into private.restaurant_service_settings(restaurant_id,revision,weekly_hours) select '${grill}',1,jsonb_agg(jsonb_build_object('weekday',d,'opens_at','00:00','closes_at','23:59')) from generate_series(0,6) d`);
  assert.deepEqual((await call(anon, `/rest/v1/restaurants?id=eq.${grill}&select=id`, undefined, 'GET').catch(() => [])), []);
  const before = await info(grill);
  assert.deepEqual([before.shown, before.blockers, before.dishes, before.missing], [false, [], 3, ['login', 'terms', 'payout']]);
  await show(grill);
  assert.deepEqual(state(grill), [true, false, 'live']);
  const seen = await call(buyer.token, `/rest/v1/restaurants?id=eq.${grill}&select=id,is_open`, undefined, 'GET');
  assert.deepEqual(seen, [{ id: grill, is_open: false }]);
  assert.equal((await call(buyer.token, `/rest/v1/menu_items?restaurant_id=eq.${grill}&select=name`, undefined, 'GET')).length, 3, 'the made-up dishes stay out');
  // Its opening hours say open now. The app must still say closed, with no reopening time.
  const [now] = await rpc(buyer, 'get_restaurant_availability', { p_restaurant_ids: [grill] });
  assert.deepEqual([now.is_open, now.reason, now.next_open_at], [false, 'manual_closed', null]);
  await closedToEveryone(grill);
  await fails(show(grill), 'ALREADY_VISIBLE');
  const after = await info(grill);
  assert.deepEqual([after.shown, after.blockers, after.note], [true, [], 'Agreed with the owner by phone']);
});

await check('way one: the admin gives the owner a login while it is visible, and it stays closed until approved', async () => {
  const owner = await account('owner'), other = await account('other');
  await rpc(boss, 'admin_onboard_restaurant_on_the_spot', { p_owner_profile_id: owner.id, p_owner_role: 'owner', p_proof_reference: 'Met at the counter', p_restaurant_id: grill });
  await login(owner);
  assert.deepEqual([state(grill), listed(grill)], [[true, false, 'submitted'], true]);
  await closedToEveryone(grill);
  await fails(openFor(owner, grill), 'APPROVAL_REQUIRED');
  await fails(rpc(boss, 'approve_restaurant', { p_restaurant_id: grill, p_decision: 'approve' }), 'TERMS_REQUIRED');
  assert.deepEqual([state(grill), listed(grill)], [[true, false, 'submitted'], true], 'a refused approval leaves it shown');
  await assert.rejects(rpc(other, 'accept_partner_terms', { p_restaurant_id: grill, p_terms_version: TERMS }));
  await rpc(owner, 'accept_partner_terms', { p_restaurant_id: grill, p_terms_version: TERMS });
  await fails(rpc(boss, 'approve_restaurant', { p_restaurant_id: grill, p_decision: 'approve' }), 'PAYOUT_REQUIRED');
  await assert.rejects(rpc(other, 'submit_partner_payout', { p_restaurant_id: grill, ...payout, p_wallet: wallet() }));
  await rpc(owner, 'submit_partner_payout', { p_restaurant_id: grill, ...payout, p_wallet: wallet() });
  await rpc(owner, 'set_restaurant_location', { p_restaurant_id: grill, p_lat: 27.9108, p_lng: 34.3306 });
  const list = await rpc(owner, 'partner_onboarding_checklist', { p_restaurant_id: grill });
  assert.deepEqual([list.terms_accepted, list.payout_ready, list.location_set, list.login_ready, list.visible], [true, true, true, true, true]);
  assert.ok((await rpc(boss, 'admin_onboarding_queue', { p_status: 'submitted' })).some(r => r.id === grill));
  await closedToEveryone(grill);
  await rpc(boss, 'approve_restaurant', { p_restaurant_id: grill, p_decision: 'approve' });
  assert.deepEqual([state(grill), listed(grill)], [[true, false, 'approved'], false]);
  await fails(order(grill), 'MERCHANT_CLOSED');
  // From here the ordinary rules hold again: the payout and the pin are locked.
  await fails(rpc(owner, 'submit_partner_payout', { p_restaurant_id: grill, ...payout, p_wallet: wallet() }), 'PAYOUT_LOCKED');
  await fails(rpc(owner, 'set_restaurant_location', { p_restaurant_id: grill, p_lat: 27.9108, p_lng: 34.3306 }), 'LOCATION_LOCKED');
  await openFor(owner, grill);
  assert.equal((await order(grill)).length, 1, 'now it takes orders');
});

await check('way two: the owner asks to manage it at sign-up, and only the admin’s approval hands it over', async () => {
  const id = listing('Lagoon Grill'); await show(id);
  const owner = await account('claimant');
  const found = await rpc(owner, 'list_claimable_restaurants', { p_search: `Lagoon Grill ${run}` });
  assert.deepEqual(found.map(r => r.restaurant_id), [id]);
  const claim = await rpc(owner, 'request_restaurant_claim', { p_restaurant_id: id, p_contact_name: 'Fixture Owner', p_contact_phone: '01001234567', p_claimant_role: 'owner', p_note: null, p_terms_version: TERMS });
  await assert.rejects(rpc(owner, 'submit_claim_evidence', { p_claim_id: claim, ...payout, p_wallet: wallet() }), /PROOF_REQUIRED/);
  await rpc(boss, 'admin_verify_claim_authority', { p_claim_id: claim, p_reference: 'Called the listed number' });
  await fails(rpc(boss, 'admin_decide_restaurant_claim', { p_claim_id: claim, p_approve: true }), 'PAYOUT_REQUIRED');
  assert.deepEqual([state(id), listed(id)], [[true, false, 'live'], true]);
  await rpc(owner, 'submit_claim_evidence', { p_claim_id: claim, ...payout, p_wallet: wallet() });
  await closedToEveryone(id);
  await rpc(boss, 'admin_decide_restaurant_claim', { p_claim_id: claim, p_approve: true });
  assert.deepEqual([state(id), listed(id)], [[true, false, 'approved'], false]);
  await login(owner); await openFor(owner, id);
  assert.equal((await order(id)).length, 1);
});

await check('an owner who signs up alone with a shorter name asks for the prepared one, in English and in Arabic', async () => {
  for (const [full, typed] of [[`Oleander ${run} Grill House`, `Oleander ${run}`], [`مطعم ياسمين ${run} البحر`, `ياسمين ${run}`]]) {
    const id = listing(full); await show(id);
    const owner = await account('alone'), places = sql('select count(*) from public.restaurants');
    sql(`update auth.users set phone='2012${String(Date.now()).slice(-8)}',phone_confirmed_at=now() where id='${owner.id}'`);
    const said = await call(service, '/rest/v1/rpc/partner_join_begin', { p_asker: owner.id, p_kind: 'restaurant',
      p_details: { name: 'Fixture Owner', shop: typed, area: zone, lat: 27.9108, lng: 34.3306, consent: true } }).then(() => '', e => e.message);
    assert.ok(said.startsWith('MAYBE_LISTED') && said.includes(`${full} ${run}`), said);
    // The same short name finds it at the dashboard's sign-up, where they ask for it.
    assert.deepEqual((await rpc(owner, 'list_claimable_restaurants', { p_search: typed })).map(r => r.restaurant_id), [id]);
    await rpc(owner, 'request_restaurant_claim', { p_restaurant_id: id, p_contact_name: 'Fixture Owner', p_contact_phone: '01001234567', p_claimant_role: 'owner', p_note: null, p_terms_version: TERMS });
    assert.deepEqual([state(id), listed(id)], [[true, false, 'live'], true], 'asking approves nothing');
    assert.equal(sql(`select count(*) from public.merchant_staff where restaurant_id='${id}' or profile_id='${owner.id}'`), '0');
    assert.equal(sql('select count(*) from public.restaurants'), places, 'no second listing');
    await closedToEveryone(id);
  }
});

await check('a hidden restaurant whose claim is approved stays hidden, as today', async () => {
  const id = listing('Quiet Grill'), owner = await account('claimant');
  const claim = await rpc(owner, 'request_restaurant_claim', { p_restaurant_id: id, p_contact_name: 'Fixture Owner', p_contact_phone: '01001234567', p_claimant_role: 'owner', p_note: null, p_terms_version: TERMS });
  await rpc(boss, 'admin_verify_claim_authority', { p_claim_id: claim, p_reference: 'Called the listed number' });
  await rpc(owner, 'submit_claim_evidence', { p_claim_id: claim, ...payout, p_wallet: wallet() });
  await rpc(boss, 'admin_decide_restaurant_claim', { p_claim_id: claim, p_approve: true });
  assert.deepEqual(state(id), [false, false, 'approved']);
  assert.ok((await info(id)).blockers.includes('ALREADY_APPROVED'));
});

await check('one press hides it again, a refusal too, and it can be shown once more', async () => {
  const id = listing('Reef Grill'); await show(id);
  await rpc(boss, 'admin_hide_partner', { p_restaurant_id: id });
  assert.deepEqual([state(id), listed(id)], [[false, false, 'live'], false]);
  await show(id); assert.deepEqual([state(id)[0], listed(id)], [true, true]);
  const owner = await account('owner');
  await rpc(boss, 'admin_onboard_restaurant_on_the_spot', { p_owner_profile_id: owner.id, p_owner_role: 'owner', p_proof_reference: 'Met at the counter', p_restaurant_id: id });
  await rpc(boss, 'approve_restaurant', { p_restaurant_id: id, p_decision: 'reject', p_reason: 'Wrong person' });
  assert.deepEqual([state(id), listed(id)], [[false, false, 'rejected'], false]);
  await rpc(boss, 'admin_remove_restaurant', { p_id: id });
});

await check('any other visible restaurant keeps its rules', async () => {
  const owner = await account('owner');
  await fails(rpc(boss, 'admin_onboard_restaurant_on_the_spot', { p_owner_profile_id: owner.id, p_owner_role: 'owner', p_proof_reference: 'Met at the counter', p_restaurant_id: grill }), 'HIDE_BEFORE_LINK');
  await fails(rpc(boss, 'approve_restaurant', { p_restaurant_id: grill, p_decision: 'approve' }), 'RESTAURANT_NOT_FOUND');
});
console.log(`${passed} checks passed`);
