// Approving a grocery and a pharmacy, against the disposable local Supabase
// stack with every migration: real sign-ins, real storage rules, the real
// checkout. Every account, shop, paper, fee and order here is made up.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { account, anon, API, call, DATABASE, rpc, sql, withAuthenticator } from './service-approval-lib.mjs';

let checks = 0;
const step = text => console.log(`ok ${++checks}  ${text}`);

const names = ['admin', 'otherAdmin', 'passwordAdmin', 'groceryOwner', 'pharmacyOwner', 'extra', 'founder', 'groceryFriend', 'rider', 'customer'];
const people = Object.fromEntries(await Promise.all(names.map(async name => [name, await account(name.toLowerCase())])));
const { admin, otherAdmin, passwordAdmin, extra, founder, groceryFriend, rider, customer } = people;
sql(`update public.users set role='admin' where id in ('${admin.id}','${otherAdmin.id}','${passwordAdmin.id}');
  insert into private.platform_owners(user_id) values('${admin.id}')`);
// Keep the two independent local Auth enrollment and verification flows sequential.
await withAuthenticator(admin);
await withAuthenticator(otherAdmin);
founder.phone = '+201000000021';
sql(`insert into public.addresses(id,user_id,kind,label,street_text,building,geo) values(gen_random_uuid(),'${founder.id}','street','Home','Made-up Street','1',st_setsrid(st_makepoint(34.3310,27.9105),4326)::geography)`);
// Both services as they are on live: switched on, private, one founder with early access.
const before = sql(`select string_agg(id||launch_stage||is_active,',' order by id) from public.verticals`);
sql(`update public.verticals set is_active=true where id in ('grocery','pharmacy')`);
sql(`insert into public.vertical_private_access(vertical_id,user_id,status,cohort,reason) select v,'${founder.id}'::uuid,'active','test','made-up founder' from unnest(array['grocery','pharmacy']) v
  union all select 'grocery','${groceryFriend.id}'::uuid,'active','test','made-up friend, groceries only'`);
const stages = sql(`select string_agg(id||launch_stage||is_active,',' order by id) from public.verticals`);

// Other made-up riders on this stack would count too.
const otherRiders = sql(`with off as (update public.drivers set is_active=false where is_active returning id) select string_agg(quote_literal(id),',') from off`);
const approve = (id, who = admin) => rpc(who, 'approve_restaurant', { p_restaurant_id: id, p_decision: 'approve', p_reason: null });
const checklist = (id, who = admin) => rpc(who, 'partner_onboarding_checklist', { p_restaurant_id: id });
const decide = (service, docs, who = admin) => rpc(who, 'admin_decide_service_papers', { p_vertical_id: service, p_required_docs: docs });
const setOpen = async (user, id, open) => assert.deepEqual((await call(user.token, `/rest/v1/restaurants?id=eq.${id}&select=is_open`, { is_open: open }, 'PATCH')).map(r => r.is_open), [open]);
const seenBy = async (token, id) => (await fetch(`${API}/rest/v1/restaurants?id=eq.${id}&select=id`, { headers: { apikey: anon, ...(token && { authorization: `Bearer ${token}` }) } }).then(a => a.json())).length;
const signUp = (service, owner, name, who = admin) => rpc(who, 'admin_onboard_shop_on_the_spot', {
  p_vertical_id: service, p_owner_profile_id: owner.id, p_owner_role: 'owner', p_proof_reference: 'Met at the counter', p_name: name,
  p_phone: '01000000000', p_zone: 'naama', p_address: 'Behind the made-up market',
});
const row = id => sql(`select vertical_id||' '||onboarding_status||' '||is_active||' '||is_open from public.restaurants where id='${id}'`);
const fees = (service, zones) => sql(`insert into public.delivery_fee_rules(zone_id,vertical_id,base_fee,per_km_fee,min_fee,free_over) select f.zone_id,'${service}',f.base_fee,0,f.min_fee,null
  from public.delivery_fee_rules f join public.zones z on z.id=f.zone_id and z.is_active where f.vertical_id='food' and z.${zones}`);
const naamaFee = Number(sql(`select base_fee from public.delivery_fee_rules where vertical_id='food' and zone_id='naama'`));
const effective = id => sql(`select public.item_in_stock(i)||' '||(i.restock_at is not null) from public.menu_items i where i.id='${id}'`);
const launch = (id, who = admin) => rpc(who, 'admin_launch_checklist', { p_restaurant_id: id });
const products = (id, who = admin) => rpc(who, 'admin_shop_products', { p_restaurant_id: id });
const onSale = id => sql(`select is_available from public.menu_items where id='${id}'`) === 't';
const sell = (owner, id, on = true) => rpc(owner, 'merchant_set_menu_item_available', { p_item_id: id, p_available: on });
async function review(shop, ids, category = 'personal_care', who = admin) {
  const chosen = (await products(shop)).filter(p => [ids].flat().includes(p.id)).map(({ id, version }) => ({ id, version }));
  return rpc(who, 'admin_review_products', { p_restaurant_id: shop, p_products: chosen, p_category: category });
}
// Every way a person who isn't on the shop's team can ask about it.
const shopTables = sql(`select c.relname from pg_class c join pg_attribute a on a.attrelid=c.oid and a.attname='restaurant_id' and not attisdropped
  where c.relnamespace='public'::regnamespace and c.relkind in ('r','v','m') and has_table_privilege('authenticated',c.oid,'select') order by 1`).split('\n');
async function nothingShown(token, shop, item, vertical) {
  const get = async path => { const a = await fetch(`${API}/rest/v1/${path}`, { headers: { apikey: anon, ...(token && { authorization: `Bearer ${token}` }) } }); const body = await a.json(); return a.ok ? body : []; };
  const ask = async (name, args) => { try { return await call(token ?? anon, `/rest/v1/rpc/${name}`, args); } catch (error) { return `${error.message}`; } };
  const lists = await Promise.all([
    get(`verticals?id=eq.${vertical}`), get(`vertical_categories?vertical_id=eq.${vertical}`), get(`restaurants?or=(id.eq.${shop},vertical_id.eq.${vertical})`), get(`menu_items?id=eq.${item}`),
    ...shopTables.map(table => get(`${table}?restaurant_id=eq.${shop}&limit=1`)),
    ask('search_catalog', { p_query: null, p_vertical: vertical }), ask('search_catalog', { p_query: null, p_restaurant_id: shop }),
    ask('get_restaurant_reviews', { p_restaurant_id: shop }), ask('get_restaurant_availability', { p_restaurant_ids: [shop] }),
  ]);
  lists.forEach((list, n) => assert.deepEqual(list, [], `place ${n} showed something: ${JSON.stringify(list).slice(0, 200)}`));
  assert.equal(await ask('can_view_vertical', { p_vertical_id: vertical }), false);
  if (!token) return lists.length;
  const near = await ask('delivery_feasibility', { p_restaurant_id: shop, p_dropoff: 'SRID=4326;POINT(34.3310 27.9105)' });
  if (typeof near !== 'string') assert.deepEqual(near.map(r => r.distance_m), [null]);
  const address = sql(`select id from public.addresses where user_id='${founder.id}'`);
  assert.match(await ask('quote_checkout', { p_restaurant_id: shop, p_address_id: address, p_subtotal_egp: 60, p_tip_egp: 0, p_promo_code: null }), /[A-Z_]{6,}/);
  return lists.length + 2;
}
async function order(shop, item, price) {
  const address = sql(`select id from public.addresses where user_id='${founder.id}'`);
  const [quote] = await rpc(founder, 'quote_checkout', { p_restaurant_id: shop, p_address_id: address, p_subtotal_egp: price, p_tip_egp: 0, p_promo_code: null });
  const [receipt] = await rpc(founder, 'place_order', { p_restaurant_id: shop, p_address_id: address, p_payment_method: 'cash_on_delivery', p_customer_phone: founder.phone,
    p_idempotency_key: randomUUID(), p_expected_total_egp: quote.total_egp,
    p_cart: [{ item_id: item, quantity: 1, modifier_option_ids: [], expected_item_name: sql(`select name from public.menu_items where id='${item}'`), expected_modifier_labels: {}, modifier_quantities: {},
      expected_base_price_egp: price, expected_modifier_prices: {}, notes: null }] });
  return { ...receipt, fee: quote.delivery_fee_egp };
}

try {
  // Samples ---------------------------------------------------------------------
  // On live, 333 marks them itself. A fresh database has none, so make two here.
  if (sql('select count(*) from private.sample_shops') === '0') sql(`with made as (insert into public.restaurants(slug,name,cover_image,zone,vertical_id,is_active,is_open,onboarding_status) values
    ('naama-market-grocery','Naama Market Grocery','','naama','grocery',false,false,'live'),('sharks-bay-pharmacy','Sharks Bay Pharmacy','','sharks_bay','pharmacy',false,false,'live')
    returning id) insert into private.sample_shops select id from made`);
  const samples = sql('select restaurant_id from private.sample_shops').split('\n').filter(Boolean);
  assert.equal(samples.length, 2);
  for (const id of samples) {
    await assert.rejects(approve(id), /RESTAURANT_NOT_FOUND/);
    assert.throws(() => sql(`update public.restaurants set is_active=true where id='${id}'`), /SAMPLE_SHOP/);
    assert.throws(() => sql(`update public.restaurants set onboarding_status='submitted',is_open=true where id='${id}'`), /SAMPLE_SHOP/);
    assert.throws(() => sql(`insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values('${extra.id}','${id}','owner')`), /SAMPLE_SHOP/);
    assert.throws(() => sql(`begin; update public.restaurants set vertical_id='food' where id='${id}'; update public.restaurants set is_active=true where id='${id}'`), /SAMPLE_SHOP/);
    assert.equal((await checklist(id)).sample, true);
  }
  step('both sample shops: no approval, no showing, no opening, no login, not even as a restaurant');

  // Who may decide --------------------------------------------------------------
  for (const who of [customer, extra, passwordAdmin]) await assert.rejects(decide('pharmacy', [], who), /NOT_AUTHORIZED|MFA_REQUIRED/);
  await assert.rejects(signUp('grocery', extra, 'Made-up Nobody', customer), /NOT_AUTHORIZED/);
  await assert.rejects(rpc(customer, 'admin_service_readiness'), /NOT_AUTHORIZED/);
  await assert.rejects(launch(samples[0], customer), /NOT_AUTHORIZED/);
  for (const docs of [[], ['tax_card'], ['commercial_reg', 'tax_card', 'food_license', 'pharmacist_license']]) await assert.rejects(decide('pharmacy', docs), /PHARMACY_LICENCE_REQUIRED/);
  assert.throws(() => sql(`insert into private.service_paper_decisions(vertical_id,required_docs,decided_by) values('pharmacy',array['tax_card'],'${admin.id}')`), /pharmacy_shows_its_licence/);
  await assert.rejects(decide('pharmacy', ['pharmacy_license'], otherAdmin), /OWNER_REQUIRED/);
  await assert.rejects(decide('pharmacy', null), /DECISION_REQUIRED/);
  await assert.rejects(decide('food', []), /DECISION_REQUIRED/);
  await assert.rejects(decide('pharmacy', ['passport']), /DECISION_REQUIRED/);
  await assert.rejects(signUp('food', extra, 'Made-up Nobody'), /INVALID_SERVICE/);
  step('papers need the authenticator code; a pharmacy’s need the platform owner and always hold the pharmacy licence, so a tax card alone is refused');

  const open = {}, sized = {};
  for (const [service, owner, docs] of [['grocery', people.groceryOwner, []], ['pharmacy', people.pharmacyOwner, ['pharmacy_license', 'pharmacist_license', 'commercial_reg', 'tax_card']]]) {
    // Sign-up -------------------------------------------------------------------
    const name = `Made-up ${service} ${randomUUID().slice(0, 8)}`;
    const shop = await signUp(service, owner, name);
    owner.token = (await call(anon, '/auth/v1/token?grant_type=password', { email: owner.email, password: owner.password })).access_token;
    assert.equal(row(shop), `${service} submitted false false`);
    assert.equal(sql(`select count(*) from public.merchant_vertical_events where restaurant_id='${shop}' and new_vertical_id='${service}' and actor_user_id='${admin.id}'`), '1');
    await assert.rejects(signUp(service, extra, name), /RESTAURANT_EXISTS/);
    step(`${service}: signed up at the counter under its own service, hidden and closed`);

    // Each missing thing, one at a time -----------------------------------------
    assert.throws(() => sql(`update public.restaurants set is_active=true where id='${shop}'`), /AUTH_REQUIRED|NOT_AUTHORIZED/);
    await assert.rejects(approve(shop, owner), /NOT_AUTHORIZED/);
    await assert.rejects(approve(shop), /MENU_EMPTY/);
    const section = sql(`insert into public.menu_sections(restaurant_id,name) values('${shop}','Shelf') returning id`);
    const add = (label, price, rx) => sql(`insert into public.menu_items(restaurant_id,section_id,name,price_egp,requires_prescription) values('${shop}','${section}','${label}',${price},${rx}) returning id`);
    // Nothing is on sale before an admin has looked at it, in either service.
    const kind = service === 'grocery' ? 'food_drink' : 'personal_care', label = service === 'grocery' ? 'Rice 1 kg' : 'Sun cream';
    let rx = null;
    if (service === 'grocery') assert.throws(() => add('Made-up tablets', 90, true), /VERTICAL_CAPABILITY_REQUIRED/);
    else rx = add('Made-up tablets', 90, true);
    const item = add(label, 60, false);
    const written = { 'the menu editor': item, ...(rx && { 'a prescription item': rx }) };
    const token = { token: owner.token };
    await rpc(token, 'import_merchant_menu', { p_restaurant_id: shop, p_rows: [{ section_name: 'Shelf', item_name: 'Made-up tablets from a file', description: '', price_egp: 40, image: '', flags: [], is_available: true }] });
    written['a file import'] = sql(`select id from public.menu_items where restaurant_id='${shop}' and name='Made-up tablets from a file'`);
    await rpc(token, 'append_merchant_menu_item', { p_restaurant_id: shop, p_section_id: section, p_name: 'Made-up tablets by hand', p_description: '', p_price_egp: 40, p_image: '', p_flags: [], p_is_available: true });
    written['a single added item'] = sql(`select id from public.menu_items where restaurant_id='${shop}' and name='Made-up tablets by hand'`);
    for (const [way, id] of Object.entries(written)) {
      assert.equal(onSale(id), false, way);
      await assert.rejects(sell(owner, id), /PRODUCT_REVIEW_REQUIRED/);
      await assert.rejects(rpc(owner, 'merchant_set_menu_item_available', { p_item_id: id, p_available: false, p_duration_minutes: 1 }), /PRODUCT_REVIEW_REQUIRED/);
      await call(owner.token, `/rest/v1/menu_items?id=eq.${id}`, { is_available: true }, 'PATCH');
      sql(`update public.menu_items set is_available=true,restock_at=now() where id='${id}'; select private.restore_due_menu_item_stock()`);
      assert.equal(onSale(id), false, `${way}, after a restock`);
    }
    await assert.rejects(approve(shop), /MENU_EMPTY/);
    for (const who of [owner, customer, passwordAdmin]) await assert.rejects(rpc(who, 'admin_review_products', { p_restaurant_id: shop, p_products: [{ id: item, version: '' }], p_category: kind }), /NOT_AUTHORIZED|MFA_REQUIRED/);
    for (const who of [owner, customer]) await assert.rejects(products(shop, who), /NOT_AUTHORIZED/);
    if (rx) {
      await assert.rejects(review(shop, rx), /NO_MEDICINE/);
      await assert.rejects(review(shop, item, 'food_drink'), /CATEGORY_REQUIRED/, 'a pharmacy sells no food');
    }
    for (const word of ['medicine', 'alcohol', 'tobacco', '']) await assert.rejects(review(shop, item, word), /CATEGORY_REQUIRED/);
    for (const bad of [null, {}, []]) await assert.rejects(rpc(admin, 'admin_review_products', { p_restaurant_id: shop, p_products: bad, p_category: kind }), /PRODUCTS_REQUIRED/);
    const seen = (await products(shop)).filter(p => [item, written['a file import']].includes(p.id)).map(({ id, version }) => ({ id, version }));
    sql(`update public.menu_items set name='${label} with something else' where id='${item}'`);
    await assert.rejects(rpc(admin, 'admin_review_products', { p_restaurant_id: shop, p_products: seen, p_category: kind }), /PRODUCT_CHANGED/);
    assert.equal(sql(`select count(*) from private.product_reviews r join public.menu_items i on i.id=r.item_id where i.restaurant_id='${shop}'`), '0', 'one changed product stops them all');
    sql(`update public.menu_items set name='${label}' where id='${item}'`);
    for (const other of samples) await assert.rejects(rpc(admin, 'admin_review_products', { p_restaurant_id: other, p_products: seen, p_category: 'hygiene' }), /PRODUCT_NOT_FOUND/);
    assert.equal(await review(shop, item, kind), 1);
    assert.equal(onSale(item), false, 'the review says what it is, the owner says that it is there');
    await sell(owner, item);
    assert.deepEqual([onSale(item), (await checklist(shop)).priced_items], [true, 1]);
    step(`${service}: nothing goes on sale unreviewed by ${Object.keys(written).length} ways of writing it, a restock or a timer; a review takes only what was on the screen`);
    await assert.rejects(approve(shop), /TERMS_REQUIRED/);
    await rpc(owner, 'accept_partner_terms', { p_restaurant_id: shop, p_terms_version: '2026-12-30-merchant-v2' });
    await assert.rejects(approve(shop), /PAYOUT_REQUIRED/);
    await rpc(owner, 'submit_partner_payout', { p_restaurant_id: shop, p_holder: 'Made-up Owner', p_wallet: '01000000000' });
    await assert.rejects(approve(shop), /PAPERS_DECISION_REQUIRED/);
    assert.deepEqual([(await checklist(shop, owner)).docs_decided, row(shop)], [false, `${service} submitted false false`]);
    step(`${service}: refused without stock, terms and payout, then refused because nobody has decided its papers`);

    await decide(service, docs);
    if (docs.length) {
      await assert.rejects(approve(shop), /KYC_INCOMPLETE/);
      for (const type of docs) {
        const path = `${owner.id}/restaurant-${type}-${Date.now()}.png`;
        await call(owner.token, `/storage/v1/object/kyc/${path}`, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), 'POST', 'image/png');
        await fetch(`${API}/rest/v1/kyc_documents`, { method: 'POST', headers: { apikey: anon, authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ subject_type: 'restaurant', subject_id: shop, doc_type: type, storage_path: path }) }).then(async a => assert.ok(a.ok, await a.text()));
        await assert.rejects(approve(shop), /KYC_INCOMPLETE/, 'a photo that nobody checked is not enough');
        await rpc(admin, 'review_kyc_document', { p_document_id: sql(`select id from public.kyc_documents where storage_path='${path}'`), p_approve: true, p_note: null });
      }
      step(`${service}: the chosen papers, both licence photos included, are uploaded by the owner and needed one by one`);
    }
    const sign = async (reference = 'Folder 1, checked in person', who = admin, documentId) =>
      rpc(who, 'admin_sign_off_pharmacy', { p_restaurant_id: shop, p_reference: reference,
        p_licence_document_id: documentId ?? (await launch(shop)).licence_document_id });
    if (rx) {
      await assert.rejects(approve(shop), /SIGNOFF_REQUIRED/, 'approved papers are not a sign-off');
      for (const who of [owner, passwordAdmin]) await assert.rejects(sign('Folder 1', who), /NOT_AUTHORIZED|MFA_REQUIRED/);
      await assert.rejects(sign('Folder 1', otherAdmin), /OWNER_REQUIRED/);
      await assert.rejects(sign(' '), /REFERENCE_REQUIRED/);
      await assert.rejects(rpc(admin, 'admin_sign_off_pharmacy', { p_restaurant_id: samples.find(id => row(id).startsWith('pharmacy')), p_reference: 'Folder 1', p_licence_document_id: randomUUID() }), /PHARMACY_REQUIRED/);
      await decide('pharmacy', [...docs, 'food_license']);
      await assert.rejects(sign(), /KYC_INCOMPLETE/);
      await decide('pharmacy', docs);
      await sign();
      assert.equal((await checklist(shop)).signed_off, true);
      const newer = sql(`insert into storage.objects(bucket_id,name) values('kyc','${owner.id}/restaurant-pharmacy_license-9.png');
        insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status,reviewed_by,created_at) values('restaurant','${shop}','pharmacy_license','${owner.id}/restaurant-pharmacy_license-9.png','approved','${admin.id}',now()+interval '1 second') returning id`);
      assert.equal((await checklist(shop)).signed_off, false, 'a sign-off is for the licence that was read');
      await assert.rejects(approve(shop), /SIGNOFF_REQUIRED/);
      sql(`update public.kyc_documents set status='rejected' where id='${newer}'`);
      await assert.rejects(sign(), /KYC_INCOMPLETE/, 'nor for one that was turned down');
      sql(`update public.kyc_documents set status='approved' where id='${newer}'`);
      await sign();
      step('pharmacy: refused until the platform owner signs off its approved licence, and again after a new licence photo');
    }
    await assert.rejects(approve(shop), /LOCATION_REQUIRED/);
    await rpc(owner, 'set_restaurant_location', { p_restaurant_id: shop, p_lat: 27.9107, p_lng: 34.3305 });
    const zones = Number(sql('select count(*) from public.zones where is_active'));
    assert.equal((await checklist(shop)).fee_gaps.length, zones);
    await assert.rejects(approve(shop), /DELIVERY_FEES_MISSING/);
    fees(service, `id<>'nabq'`);
    await assert.rejects(approve(shop), /DELIVERY_FEES_MISSING nabq/);
    // One area is wrong in each way a rule can be. Each try is rolled back.
    const rule = (values, vertical = `'${service}'`) => `insert into public.delivery_fee_rules(zone_id,vertical_id,base_fee,per_km_fee,min_fee,free_over) values('nabq',${vertical},${values})`;
    const nabq = Number(sql(`select base_fee from public.delivery_fee_rules where vertical_id='food' and zone_id='nabq'`));
    for (const [why, change, gap] of [
      ['another amount', rule(`${nabq + 5},0,0,null`), 'nabq'], ['a charge by distance', rule(`${nabq},1,0,null`), 'nabq'], ['a higher minimum', rule(`${nabq},0,${nabq + 9},null`), 'nabq'],
      ['free over a basket', rule(`${nabq},0,0,500`), 'nabq'], ['a rule for every service', rule(`${nabq},0,0,null`, 'null'), 'nabq'],
      ['no rule of Food’s to match', `${rule(`${nabq},0,0,null`)}; delete from public.delivery_fee_rules where vertical_id='food' and zone_id='nabq'`, 'nabq'],
      ['a new fee for Food', `${rule(`${nabq},0,0,null`)}; update public.delivery_fee_rules set base_fee=base_fee+5 where vertical_id='food' and zone_id='nabq'`, 'nabq'],
      ['no active area', 'update public.zones set is_active=false', 'no_active_area'], ['the same fee', rule(`${nabq},0,0,null`), ''],
    ]) assert.equal(sql(`begin; ${change}; select array_to_string(private.service_fee_gaps('${service}'),','); rollback`), gap, why);
    const ready = (await rpc(admin, 'admin_service_readiness')).find(s => s.service === service);
    assert.ok(!ready.shops.some(other => samples.includes(other.id)));
    assert.deepEqual({ ...ready, shops: ready.shops.filter(other => other.id === shop) }, { service, stage: 'private', required_docs: [...docs].sort(), fee_gaps: ['nabq'], visible_shops: 0,
      shops: [{ id: shop, name, status: 'submitted', visible: false, signed_off: Boolean(rx) }] });
    fees(service, `id='nabq'`);
    step(`${service}: refused without a pin, and while even one of ${zones} areas has no fee, another amount than Food’s, a distance charge, a free threshold or only a shared rule`);

    // A required choice that is sold out -------------------------------------------
    {
      const group = sql(`insert into public.modifiers(item_id,name,required,min_select,max_select) values('${item}','Size',true,0,2) returning id`);
      const [small, large] = ['Small', 'Large'].map(size => sql(`insert into public.modifier_options(modifier_id,name) values('${group}','${size}') returning id`));
      await review(shop, item, kind); await sell(owner, item);
      const stock = async (options, set) => {
        sql(`update public.modifier_options set ${set} where id in (${options.map(id => `'${id}'`).join(',')})`);
        const { priced_items: sellable, options_sold_out: blocked } = await checklist(shop);
        assert.equal(onSale(item), true, 'the product itself stays on sale');
        return [sellable, blocked];
      };
      assert.deepEqual(await stock([small, large], 'is_available=true'), [1, 0]);
      assert.deepEqual(await stock([small, large], 'is_available=false'), [0, 1]);
      await assert.rejects(approve(shop), /MENU_EMPTY/, 'the only product can’t be ordered');
      assert.deepEqual(await stock([small], `restock_at=now()+interval '1 hour'`), [0, 1], 'a choice that comes back later is not in stock');
      assert.deepEqual(await stock([small], `restock_at=now()-interval '1 second'`), [1, 0], 'one whose time has come is, as the app sees it');
      const need = values => sql(`update public.modifiers set ${values} where id='${group}'`);
      need('min_select=2'); await review(shop, item, kind); await sell(owner, item);
      assert.deepEqual(await stock([small], 'is_available=true,restock_at=null'), [0, 1], 'two choices are asked for and one is there');
      assert.deepEqual(await stock([large], 'is_available=true'), [1, 0]);
      need('required=false'); await review(shop, item, kind); await sell(owner, item);
      assert.deepEqual(await stock([small, large], 'is_available=false'), [1, 0], 'an optional group can be left out');
      need('required=true,min_select=1'); await review(shop, item, kind); await sell(owner, item);
      assert.deepEqual(await stock([small, large], 'is_available=false'), [0, 1]);
      await assert.rejects(approve(shop), /MENU_EMPTY/);
      assert.deepEqual(await stock([large], 'is_available=true'), [1, 0], 'restored');
      sized[service] = { group, small, large };
    }
    step(`${service}: a shop whose only product has its required choices sold out is refused, and accepted once enough of them are back`);

    // Approval, opening, ordering -------------------------------------------------
    const cash = enabled => sql(`update public.restaurants set accepts_cash=${enabled} where id='${shop}'`);
    cash(false);
    assert.equal((await checklist(shop)).accepts_cash, false);
    assert.ok((await launch(shop)).todo.includes('CASH_DISABLED'));
    await assert.rejects(approve(shop), /CASH_DISABLED/);
    cash(true);
    // A delayed stock sweep must not postpone either approval or the first opening.
    const timed = when => sql(`update public.menu_items set is_available=false,restock_at=now()+interval '${when}' where id='${item}'`);
    timed('1 hour');
    await assert.rejects(approve(shop), /MENU_EMPTY/);
    timed('-1 minute');
    assert.equal((await checklist(shop)).priced_items, 1);
    await approve(shop);
    assert.equal(row(shop), `${service} approved true false`);
    cash(false);
    await assert.rejects(setOpen(owner, shop, true), /CASH_DISABLED/);
    cash(true);
    timed('-2 minutes');
    await setOpen(owner, shop, true);
    assert.throws(() => cash(false), /CASH_DISABLED/);
    await setOpen(owner, shop, false);
    sql('select private.restore_due_menu_item_stock()');
    assert.equal(onSale(item), true);
    step(`${service}: cash required at approval and opening, timed stock usable before and after the sweep`);
    sql(`update public.modifier_options set is_available=false where modifier_id='${sized[service].group}'`);
    await assert.rejects(setOpen(owner, shop, true), /MENU_EMPTY/, 'the same count is made at each opening');
    sql(`delete from public.modifiers where id='${sized[service].group}'`);
    assert.equal((await checklist(shop, owner)).unreviewed_products > 0, true);
    await review(shop, item, kind);
    assert.equal((await checklist(shop, owner)).reviewed_off_sale, 1, 'the owner is told to put it back on sale');
    await sell(owner, item);
    assert.equal((await checklist(shop, owner)).reviewed_off_sale, 0);
    assert.deepEqual([await seenBy(null, shop), await seenBy(customer.token, shop), await seenBy(founder.token, shop)], [0, 0, 1]);
    await assert.rejects(setOpen(admin, shop, true));
    await setOpen(owner, shop, true);
    step(`${service}: approved closed, opened only by its owner, and still hidden from the public`);

    // Early access stays early access.
    const places = [await nothingShown(null, shop, item, service), await nothingShown(customer.token, shop, item, service)];
    assert.equal(await seenBy(groceryFriend.token, shop), service === 'grocery' ? 1 : 0, 'early access to groceries shows no pharmacy');
    if (rx) await nothingShown(groceryFriend.token, shop, item, service);
    step(`${service}: approved and open in early access, and found in none of ${places[0] + places[1]} places a visitor or customer can ask`);

    const receipt = await order(shop, item, 60);
    assert.equal(receipt.fee, naamaFee);
    assert.equal(sql(`select vertical_id||' '||delivery_fee_egp from public.orders where id='${receipt.id}'`), `${service} ${naamaFee}`);
    if (rx) await assert.rejects(order(shop, rx, 90), /ITEM_UNAVAILABLE/);
    {
      const again = async why => {
        assert.equal(onSale(item), false, why);
        await assert.rejects(order(shop, item, 60), /ITEM_UNAVAILABLE/);
        await review(shop, item, 'hygiene'); await sell(owner, item);
      };
      await call(owner.token, `/rest/v1/menu_items?id=eq.${item}`, { price_egp: 61 }, 'PATCH');
      await call(owner.token, `/rest/v1/menu_items?id=eq.${item}`, { price_egp: 60 }, 'PATCH');
      assert.equal(onSale(item), true, 'a price is not part of the review');
      await call(owner.token, `/rest/v1/menu_items?id=eq.${item}`, { description: 'Now with made-up tablets' }, 'PATCH');
      await again('a changed product needs a new review');
      const group = sql(`insert into public.modifiers(item_id,name) values('${item}','Extras') returning id`);
      await again('so does a new group of options');
      const extraOption = sql(`insert into public.modifier_options(modifier_id,name) values('${group}','Made-up tablets') returning id`);
      await again('and a new option');
      sql(`update public.modifier_options set price_delta_egp=1 where id='${extraOption}'; update public.modifier_options set price_delta_egp=0 where id='${extraOption}'`);
      assert.equal(onSale(item), true);
      sql(`delete from public.modifiers where id='${group}'`);
      await again('and a removed one');
      await review(shop, item, null);
      assert.equal(onSale(item), false, 'a review can be taken back');
      await review(shop, item, kind); await sell(owner, item);
      step(`${service}: a new text or option, or a removed one, takes a product off sale until it is reviewed again`);

      // A paused product with a restock time still ahead: the review ends, and the time with it.
      const pause = async () => { await rpc(owner, 'merchant_set_menu_item_available', { p_item_id: item, p_available: false, p_duration_minutes: 30 }); assert.equal(effective(item), 'false true'); };
      const extras = sql(`insert into public.modifiers(item_id,name) values('${item}','Extras') returning id`), choice = sql(`insert into public.modifier_options(modifier_id,name) values('${extras}','Bag') returning id`);
      await review(shop, item, kind); await sell(owner, item);
      for (const [why, change, wait] of [
        ['the review is taken back', () => review(shop, item, null), 'wait'],
        ['a choice is renamed', () => sql(`update public.modifier_options set name=name||' with something else' where id='${choice}'`), 'wait'],
        ['a choice is added', () => sql(`insert into public.modifier_options(modifier_id,name) values('${extras}','Made-up tablets')`)],
        ['the group asks for more', () => sql(`update public.modifiers set required=not required where id='${extras}'`)],
        ['its text changes', () => call(owner.token, `/rest/v1/menu_items?id=eq.${item}`, { description: `Changed ${randomUUID()}` }, 'PATCH')],
      ]) {
        const end = Date.now() + 1500;
        if (wait) await rpc(owner, 'merchant_set_menu_item_available', { p_item_id: item, p_available: false, p_restock_at: new Date(end).toISOString() });
        else await pause();
        assert.equal(effective(item), 'false true');
        await change();
        assert.equal(effective(item), 'false false', why);
        if (wait) {
          // The old time really passes: checked before the sweep, then after it.
          await new Promise(done => setTimeout(done, end - Date.now() + 200));
          assert.equal(effective(item), 'false false', `${why}, before the sweep`);
          sql('select private.restore_due_menu_item_stock()');
          assert.equal(effective(item) + onSale(item), 'false falsefalse', `${why}, after the sweep`);
        }
        // Nor can a time that is already due be written on it.
        const later = sql(`begin; update public.menu_items set restock_at=now()-interval '1 second' where id='${item}';
          select public.item_in_stock(i) from public.menu_items i where id='${item}'; select private.restore_due_menu_item_stock(); select public.item_in_stock(i)||' '||i.is_available from public.menu_items i where id='${item}'; rollback`).split('\n').filter(Boolean);
        assert.deepEqual([later[0], later.at(-1)], ['f', 'false false'], `${why}, once the old time has passed`);
        assert.deepEqual((await call(anon, '/rest/v1/rpc/search_catalog', { p_query: null, p_restaurant_id: shop })), []);
        await assert.rejects(order(shop, item, 60), /ITEM_UNAVAILABLE/, why);
        await review(shop, item, kind);
        assert.equal(effective(item), 'false false', 'a new review does not bring the old time back');
        await sell(owner, item);
      }
      // A reviewed product keeps its timer, and comes back by itself.
      await pause();
      sql(`update public.menu_items set restock_at=now()-interval '1 second' where id='${item}'`);
      assert.equal(effective(item), 'true true');
      sql('select private.restore_due_menu_item_stock()');
      assert.equal(effective(item), 'true false');
      sql(`delete from public.modifiers where id='${extras}'`);
      await review(shop, item, kind); await sell(owner, item);
      step(`${service}: a paused product loses its restock time when its review ends, in 5 ways, and stays off sale before and after the sweep`);
    }
    if (rx) {
      const oldId = (await launch(shop)).licence_document_id;
      // Simulate a sign-off lapse without updating the venue. A stale open
      // listing must still be refused by the separate order insert guard.
      assert.throws(() => sql(`begin;
        update private.shop_signoffs set withdrawn_at=now() where restaurant_id='${shop}' and withdrawn_at is null;
        insert into public.orders(restaurant_id) values('${shop}');
        rollback`), /MERCHANT_CLOSED/);
      const unchanged = () => sql(`select status from public.orders where id='${receipt.id}'`);
      const oldStatus = unchanged();
      const replacement = sql(`insert into storage.objects(bucket_id,name) values('kyc','${owner.id}/restaurant-pharmacy_license-10.png');
        insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status,created_at)
        values('restaurant','${shop}','pharmacy_license','${owner.id}/restaurant-pharmacy_license-10.png','pending',now()+interval '1 day') returning id`);
      assert.equal(row(shop), 'pharmacy submitted false false');
      assert.equal((await checklist(shop)).signed_off, false);
      await assert.rejects(order(shop, item, 60));
      await assert.rejects(sign('Old document', admin, oldId), /LICENCE_CHANGED/);
      await rpc(admin, 'review_kyc_document', { p_document_id: replacement, p_approve: false, p_note: 'Photo unclear' });
      await assert.rejects(approve(shop), /KYC_INCOMPLETE/);
      await rpc(admin, 'review_kyc_document', { p_document_id: replacement, p_approve: true, p_note: null });
      await assert.rejects(approve(shop), /SIGNOFF_REQUIRED/);
      await sign(); await approve(shop); await setOpen(owner, shop, true);
      await rpc(admin, 'review_kyc_document', { p_document_id: replacement, p_approve: false, p_note: 'Photo withdrawn' });
      assert.equal(row(shop), 'pharmacy submitted false false');
      assert.equal(unchanged(), oldStatus);
      await rpc(admin, 'review_kyc_document', { p_document_id: replacement, p_approve: true, p_note: null });
      await sign(); await approve(shop); await setOpen(owner, shop, true);
      step('pharmacy: replacement and rejection stop new orders without changing an existing order, and stale sign-off fails');
      await rpc(admin, 'admin_withdraw_pharmacy_sign_off', { p_restaurant_id: shop, p_reason: 'Made-up licence ran out' });
      assert.equal(row(shop), 'pharmacy submitted false false');
      await assert.rejects(order(shop, item, 60));
      await assert.rejects(approve(shop), /SIGNOFF_REQUIRED/);
      await sign();
      await approve(shop);
      await setOpen(owner, shop, true);
      step('pharmacy: a withdrawn sign-off hides the shop at once');
    }
    step(`${service}: a founder's order takes the set fee${rx ? ', and a prescription item is refused' : ''}`);

    // Later changes ----------------------------------------------------------------
    assert.throws(() => sql(`update public.restaurants set geo=null where id='${shop}'`), /LOCATION_REQUIRED/);
    await assert.rejects(rpc(admin, 'admin_assign_merchant_vertical', { p_restaurant_id: shop, p_new_vertical_id: 'food', p_reason: 'made-up move' }), /MERCHANT_VISIBLE/);
    sql(`delete from public.delivery_fee_rules where vertical_id='${service}' and zone_id='naama'`);
    await assert.rejects(order(shop, item, 60), /DELIVERY_FEE_MISSING/);
    await setOpen(owner, shop, false);
    await assert.rejects(setOpen(owner, shop, true), /DELIVERY_FEES_MISSING/);
    sql(`insert into public.delivery_fee_rules(zone_id,vertical_id,base_fee) values('naama',null,${naamaFee})`);
    await assert.rejects(setOpen(owner, shop, true), /DELIVERY_FEES_MISSING/, 'a rule for every service does not stand in');
    sql(`delete from public.delivery_fee_rules where vertical_id is null and zone_id='naama'`);
    fees(service, `id='naama'`);
    await decide(service, [...docs, 'food_license']);
    await assert.rejects(setOpen(owner, shop, true), /KYC_INCOMPLETE/);
    await decide(service, docs);
    await setOpen(owner, shop, true);
    step(`${service}: a deleted fee stops checkout instead of charging 30, and each opening checks again`);
    open[service] = { shop, owner, item };
  }

  // Two people at once -------------------------------------------------------------------
  {
    const { shop, owner, item } = open.grocery;
    const group = sql(`insert into public.modifiers(item_id,name) values('${item}','Extras') returning id`);
    const { version } = (await products(shop)).find(p => p.id === item);
    // The owner adds an option in a slow transaction; the review arrives in the middle of it.
    const slow = execFile('psql', [DATABASE, '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', `begin; insert into public.modifier_options(modifier_id,name) values('${group}','Made-up tablets'); select pg_sleep(1.5); commit`]);
    const slowDone = new Promise((done, fail) => slow.on('exit', exit => exit ? fail(new Error('slow writer failed')) : done()));
    await new Promise(done => setTimeout(done, 500));
    const outcome = await rpc(admin, 'admin_review_products', { p_restaurant_id: shop, p_products: [{ id: item, version }], p_category: 'food_drink' }).catch(error => error.message);
    await slowDone;
    assert.match(String(outcome), /PRODUCT_CHANGED/);
    assert.equal(sql(`select private.product_reviewed('${item}')`), 'f');
    sql(`delete from public.modifiers where id='${group}'`);
    await review(shop, item, 'food_drink'); await sell(owner, item);
    step('grocery: an option added while a review is being saved can’t slip in with it');
  }

  // The launch checklist ---------------------------------------------------------------
  {
    const { shop, owner } = open.grocery;
    const zones = Number(sql('select count(*) from public.zones where is_active'));
    const sent = sql('select last_value from net.http_request_queue_id_seq');
    let list = await launch(shop);
    assert.deepEqual([list.todo, list.shop_alerts, list.riders], [['SHOP_ALERTS', 'RIDER_APPROVED', 'RIDER_NEAR'], { logins: 1, with_alerts: 0 }, { approved: 0, with_alerts: 0, near_and_free: 0, near_with_alerts: 0, near_with_cash_room: 0 }]);
    assert.deepEqual([list.pickup, list.areas.length, list.areas.every(a => a.fee), list.dispatch.staffed_areas], [{ pin: true, inside: true }, zones, true, zones]);
    const reach = list.areas.filter(a => a.in_reach).length;
    assert.ok(reach > 0 && reach < zones, `${reach} of ${zones}`);
    assert.equal(reach, Number(sql(`select count(*) from public.zones z, public.restaurants r where z.is_active and r.id='${shop}' and st_distance(r.geo,z.centroid)<=8000`)));

    const phone = (user, surface, project) => rpc(user, 'register_app_push_token', { p_token: `ExponentPushToken[${randomBytes(11).toString('hex')}]`, p_platform: 'android', p_app_surface: surface, p_project_id: project });
    await phone(owner, 'customer', 'd3628b78-b35a-4d15-a48a-c12b9579b682');
    assert.equal((await launch(shop)).shop_alerts.with_alerts, 0, 'the customer app does not ring for the shop');
    await phone(owner, 'restaurant', 'b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0');
    assert.deepEqual((await launch(shop)).todo, ['RIDER_APPROVED', 'RIDER_NEAR']);
    assert.ok((await launch(open.pharmacy.shop)).todo.includes('SHOP_ALERTS'), 'one shop’s phone is not another’s');

    sql(`update public.users set role='driver' where id='${rider.id}'`);
    const driver = sql(`insert into public.drivers(profile_id,name,phone,is_active,is_verified) values('${rider.id}','Made-up rider','01000000000',true,false) returning id`);
    for (const type of ['national_id', 'driving_license', 'vehicle_reg']) sql(`insert into storage.objects(bucket_id,name) values('kyc','${rider.id}/driver-${type}-1.png');
      insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status,reviewed_by) values('driver','${driver}','${type}','${rider.id}/driver-${type}-1.png','approved','${admin.id}')`);
    assert.ok((await launch(shop)).todo.includes('RIDER_APPROVED'), 'papers alone are not an approval');
    sql(`update public.drivers set is_verified=true where id='${driver}'`);
    assert.deepEqual((await launch(shop)).todo, ['RIDER_ALERTS', 'RIDER_NEAR']);
    await phone(rider, 'driver', '85b2822a-7672-4a68-b7af-364773c5500c');
    assert.deepEqual((await launch(shop)).todo, ['RIDER_NEAR']);
    const at = (lng, lat, ago) => sql(`update public.drivers set current_geo=st_setsrid(st_makepoint(${lng},${lat}),4326)::geography,last_ping_at=now()-interval '${ago}',status='online' where id='${driver}'`);
    at(34.3300, 27.9100, '2 hours');
    assert.deepEqual((await launch(shop)).todo, ['RIDER_NEAR'], 'an old position does not count');
    at(34.4500, 28.1000, '1 second');
    assert.deepEqual((await launch(shop)).todo, ['RIDER_NEAR'], 'nor does a rider too far away');
    at(34.3300, 27.9100, '1 second');
    list = await launch(shop);
    assert.deepEqual([list.todo, list.riders], [[], { approved: 1, with_alerts: 1, near_and_free: 1, near_with_alerts: 1, near_with_cash_room: 1 }]);
    step(`launch checklist: owner and rider alerts per app and per shop, a rider who is near, and ${reach} of ${zones} areas in reach`);

    // What the same shop would be told with other settings. Each try is rolled back.
    const what = change => JSON.parse(sql(`begin; ${change}; select set_config('request.jwt.claims','${JSON.stringify({ sub: admin.id, role: 'authenticated', aal: 'aal2' })}',true) is null;
      select public.admin_launch_checklist('${shop}'); rollback`).split('\n').at(-1));
    const automatic = what(`update public.platform_settings set value='"auto"' where key='dispatch_mode'`);
    const noRoom = what(`update public.platform_settings set value='"enforce"' where key='driver_cod_limit_mode';
      insert into public.driver_cash_ledger(driver_id,delta_egp,reason,note,actor_id) values('${driver}',100000,'adjustment','Simulated balance','${admin.id}')`);
    assert.equal(noRoom.riders.near_with_cash_room, 0);
    assert.deepEqual(noRoom.todo, ['RIDER_CASH_LIMIT']);
    // Only the distant rider has the app. The near rider cannot get the offer.
    const distant = randomUUID();
    const split = what(`update public.users set role='driver' where id='${extra.id}';
      insert into public.drivers(id,profile_id,name,phone,is_active,is_verified)
        values('${distant}','${extra.id}','Distant rider','01000000001',true,false);
      insert into storage.objects(bucket_id,name) select 'kyc','${extra.id}/driver-'||doc_type||'-2.png'
        from public.kyc_documents where subject_id='${driver}';
      insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status,reviewed_by)
        select 'driver','${distant}',doc_type,'${extra.id}/driver-'||doc_type||'-2.png','approved','${admin.id}'
        from public.kyc_documents where subject_id='${driver}';
      update public.drivers set is_verified=true where id='${distant}';
      update public.drivers set current_geo=st_setsrid(st_makepoint(34.45,28.1),4326)::geography,last_ping_at=now(),status='online' where id='${distant}';
      update public.push_tokens set user_id='${extra.id}' where user_id='${rider.id}' and app_surface='driver'`);
    assert.deepEqual(split.riders, { approved: 2, with_alerts: 1, near_and_free: 1, near_with_alerts: 0, near_with_cash_room: 0 });
    assert.deepEqual(split.todo, ['RIDER_NEAR_ALERTS']);
    step('launch checklist: distant alerts cannot cover a nearby rider, and an enforced cash ceiling blocks readiness');
    assert.deepEqual([automatic.todo, automatic.dispatch.automatic_areas, automatic.dispatch.staffed_areas], [[], zones, 0]);
    assert.deepEqual(what(`update public.platform_settings set value='"auto"' where key='dispatch_mode'; select cron.alter_job(jobid,active:=false) from cron.job where jobname='sharmeats-dispatch-sweep'`).todo, ['DISPATCH_AUTOMATIC']);
    const mixed = what(`update public.zones set dispatch_mode='auto' where id='naama'`).dispatch;
    assert.deepEqual([mixed.automatic_areas, mixed.staffed_areas], [1, zones - 1]);
    assert.deepEqual(what(`delete from public.delivery_fee_rules where vertical_id='grocery' and zone_id='nabq'`).todo, ['AREA_FEES']);
    const noPin = what(`alter table public.restaurants disable trigger user; update public.restaurants set geo=null where id='${shop}'`);
    assert.deepEqual(noPin.todo, ['RIDER_NEAR', 'PICKUP_PIN', 'NO_AREA_IN_REACH']);
    assert.deepEqual(what(`alter table public.restaurants disable trigger user; update public.restaurants set geo=st_setsrid(st_makepoint(31.2,30.0),4326)::geography where id='${shop}'`).todo, ['RIDER_NEAR', 'PICKUP_OUTSIDE', 'NO_AREA_IN_REACH']);
    assert.equal(sql('select last_value from net.http_request_queue_id_seq'), sent);
    step('launch checklist: automatic and staffed dispatch, a stopped sweep, a missing fee or pin are each named, and nothing is sent');
  }

  // Going public -----------------------------------------------------------------------
  for (const [service, { shop, owner, item }] of Object.entries(open)) {
    const other = service === 'grocery' ? 'pharmacy' : 'grocery', otherRow = row(open[other].shop);
    sql(`update public.verticals set launch_stage='public' where id='${service}'`);
    assert.equal(row(shop), `${service} submitted false false`);
    assert.equal(row(open[other].shop), otherRow, 'the other service is left alone');
    assert.deepEqual([await seenBy(null, shop), await seenBy(customer.token, shop), await seenBy(founder.token, shop)], [0, 0, 0]);
    assert.deepEqual(await call(anon, '/rest/v1/rpc/search_catalog', { p_query: null, p_vertical: service }), []);
    await assert.rejects(setOpen(owner, shop, true), /PARTNER_HIDDEN|APPROVAL_REQUIRED/);
    assert.throws(() => sql(`select set_config('request.jwt.claims','${JSON.stringify({ sub: admin.id, role: 'authenticated', aal: 'aal2' })}',false); update public.restaurants set is_active=true where id='${shop}'`), /APPROVAL_REQUIRED/);
    await approve(shop);
    assert.equal(await seenBy(null, shop), 1, 'a new approval, given for the public, shows it');
    // Its products and their reviews were kept, so opening is all that is left, and only the owner can.
    assert.equal(sql(`select private.product_reviewed('${item}')||' '||is_available from public.menu_items where id='${item}'`), 'true true');
    await assert.rejects(setOpen(admin, shop, true));
    await setOpen(owner, shop, true);
    assert.equal(sql(`select count(*) from private.shop_snapshots where restaurant_id='${shop}' and reason='service went public' and is_active`), '1');
    // A pause of the whole service and back is a new launch too.
    sql(`update public.verticals set is_active=false where id='${service}'; update public.verticals set is_active=true where id='${service}'`);
    assert.equal(row(shop), `${service} submitted false false`);
    sql(`update public.verticals set launch_stage='private' where id='${service}'`);
    assert.equal(await seenBy(null, shop), 0);
    assert.ok(item);
    step(`${service}: when the service goes public, a shop approved in early access is hidden until it is approved again and its owner opens it`);
  }

  // A restaurant that turns out to be a pharmacy -------------------------------------
  const moved = await rpc(admin, 'admin_onboard_restaurant_on_the_spot', { p_owner_profile_id: extra.id, p_owner_role: 'owner', p_proof_reference: 'Met at the counter',
    p_name: `Made-up mover ${randomUUID().slice(0, 8)}`, p_phone: '01000000000', p_zone: 'naama', p_address: 'Behind the made-up market' });
  sql(`update public.restaurants set onboarding_status='approved' where id='${moved}'`);
  await rpc(admin, 'admin_assign_merchant_vertical', { p_restaurant_id: moved, p_new_vertical_id: 'pharmacy', p_reason: 'made-up move' });
  assert.equal(row(moved), 'pharmacy submitted false false');
  step('a restaurant approval does not carry over when a shop moves to another service');

  assert.equal(sql(`select string_agg(id||launch_stage||is_active,',' order by id) from public.verticals`), stages);
  step('no launch stage changed');
} finally {
  sql(`delete from private.platform_owners where user_id='${admin.id}'; update public.drivers set is_active=false,is_verified=false,status='offline' where profile_id='${rider.id}';
    ${otherRiders && `update public.drivers set is_active=true where id in (${otherRiders});`}
    update public.restaurants set is_active=false where vertical_id in ('grocery','pharmacy') and is_active;
    update public.verticals set launch_stage='private' where id in ('grocery','pharmacy');
    delete from public.delivery_fee_rules where vertical_id in ('grocery','pharmacy'); delete from private.service_paper_decisions;
    update public.verticals set is_active=false where id in ('grocery','pharmacy') and '${before}' like '%'||id||'privatefalse%'`);
}
console.log(`PASS ${checks} grocery and pharmacy checks on the real stack`);
