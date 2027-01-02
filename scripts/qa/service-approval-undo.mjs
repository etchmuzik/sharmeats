// Rehearse installing and undoing 333 and 337 on the disposable local stack.
// Every rehearsal rolls back, leaving both migrations installed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DATABASE, sql } from './service-approval-lib.mjs';

let checks = 0;
const step = text => console.log(`ok ${++checks}  ${text}`);
const INSTALL = '\\i supabase/migrations/333_grocery_pharmacy_approval.sql\n', UNDO = '\\i scripts/rollback-333-grocery-pharmacy-approval.sql\n';
// Roll back dependent migrations in reverse order inside our own transaction.
const undo = name => readFileSync(`scripts/rollback-${name}.sql`, 'utf8').replace(/^(begin|commit);\s*$/gm, '');
const UNDO_337 = undo('337-service-readiness');
// 339 also patches approve_restaurant. Restore the exact pre-339 body
// before the older rollback tries to restore the food-only predicate.
const UNDO_PICKUPS = [undo('340-store-pickup-payee'), undo('339-store-pickups')].join('\n');
const UNDO_PURCHASES = [undo('342-independent-purchase-settlement'), undo('341-independent-purchases')].join('\n');
// 345 patches approve_restaurant and the publication guard on top of all of these.
const UNDO_SHOWN = undo('345-show-agreed-closed');
const LATER = [UNDO_SHOWN, UNDO_PURCHASES, UNDO_PICKUPS, UNDO_337, undo('334-partner-autopilot')].join('\n');
assert.doesNotMatch(LATER, /^\s*(commit|end|rollback)\s*;/im);
const RECORDS = ['service_paper_decisions', 'shop_signoffs', 'product_reviews', 'sample_shops', 'shop_snapshots'];
/** Runs one script in a transaction that never commits. Lines printed with "say" come back. */
function rehearse(script, refused, before = LATER) {
  const run = spawnSync('psql', [DATABASE, '-XAtq', '-v', 'ON_ERROR_STOP=1'], { input: `begin;\n${before}\n${script}\nrollback;`, encoding: 'utf8' });
  if (refused) { assert.notEqual(run.status, 0, 'it went through'); assert.match(run.stderr, refused); return []; }
  assert.equal(run.status, 0, run.stderr.split('\n').filter(line => /ERROR|DETAIL|CONTEXT/.test(line)).join('\n'));
  return run.stdout.split('\n').filter(line => line.startsWith('say ')).map(line => line.slice(4));
}
const say = query => `select 'say '||coalesce((${query})::text,'nothing');\n`;
const as = id => `select set_config('request.jwt.claims','${id ? JSON.stringify({ sub: id, role: 'authenticated', aal: 'aal2' }) : ''}',true);\n`;
const code = `select md5(string_agg(pg_get_functiondef(p.oid)||coalesce(p.proacl::text,''),'' order by p.oid::regprocedure::text)) from pg_proc p where pronamespace in ('public'::regnamespace,'private'::regnamespace) and prokind='f'`;
const triggers = `select md5(string_agg(pg_get_triggerdef(oid),'' order by pg_get_triggerdef(oid))) from pg_trigger where not tgisinternal`;
const stock = `select md5(string_agg(i::text,'' order by i.id)) from public.menu_items i`;
const fees = `select count(*)||md5(string_agg(f::text,'' order by f.id)) from public.delivery_fee_rules f`;
const records = RECORDS.slice(0, 4).map(table => `(select count(*)||coalesce(md5(string_agg(t::text,'' order by t::text)),'') from private.${table} t)`).join(`||' '||`);

// Before 333: undone, and with none of its records. Only this transaction sees it.
const fresh = `${UNDO}drop table ${RECORDS.map(table => `private.${table}`).join(',')};\ndelete from public.merchant_staff where restaurant_id in (select id from public.restaurants where vertical_id in ('grocery','pharmacy'));
  update public.menu_items set is_available=false,restock_at=null where restaurant_id in (select id from public.restaurants where vertical_id in ('grocery','pharmacy'));
  update public.restaurants set slug='old-'||id,onboarding_status='submitted' where vertical_id in ('grocery','pharmacy');\n`;
const [market, chemist, draft] = [randomUUID(), randomUUID(), randomUUID()];
const row = (id, slug, service, status) => `insert into public.restaurants(id,slug,name,cover_image,zone,vertical_id,is_active,is_open,onboarding_status) values('${id}','${slug}','${slug}','','naama','${service}',false,false,'${status}');
  insert into public.menu_sections(id,restaurant_id,name) values('${id}','${id}','Shelf');\n`;
const item = (shop, name, on, back = 'null') => `insert into public.menu_items(restaurant_id,section_id,name,price_egp,is_available,restock_at) values('${shop}','${shop}','${name}',10,${on},${back});\n`;
const samples = row(market, 'naama-market-grocery', 'grocery', 'live') + row(chemist, 'sharks-bay-pharmacy', 'pharmacy', 'live')
  + item(market, 'Sample rice', true) + item(market, 'Sample tea, back soon', false, `now()+interval '2 hours'`) + item(market, 'Sample milk, sold out', false)
  + item(chemist, 'Sample soap', true) + item(chemist, 'Sample cream, back tomorrow', false, `now()+interval '1 day'`);
const quiet = row(draft, 'made-up-draft', 'grocery', 'draft') + item(draft, 'Draft rice', false);

// 1. Stock that is already there -----------------------------------------------------
{
  const out = rehearse(`${fresh}${samples}${quiet}${say(stock)}${say(fees)}${INSTALL}${say(stock)}${say(fees)}
    ${say(`select count(*) from private.sample_shops where restaurant_id in ('${market}','${chemist}')`)}
    ${say(`select string_agg(x->>'name'||' '||(x->>'is_available')||' '||(x->>'restock_at' is not null),', ' order by x->>'name') from private.shop_snapshots s,jsonb_array_elements(s.stock) x where s.reason='before 333' and s.restaurant_id in ('${market}','${chemist}','${draft}')`)}
    ${say(`select bool_and((x->>'is_available')::boolean=i.is_available and (x->>'restock_at')::timestamptz is not distinct from i.restock_at) from private.shop_snapshots s,jsonb_array_elements(s.stock) x join public.menu_items i on i.id=(x->>'id')::uuid`)}`);
  assert.deepEqual([out[2], out[3]], [out[0], out[1]], 'no product row and no fee changed');
  assert.equal(out[4], '2');
  assert.equal(out[5], 'Draft rice false false, Sample cream, back tomorrow false true, Sample milk, sold out false false, Sample rice true false, Sample soap true false, Sample tea, back soon false true');
  assert.equal(out[6], 'true');
  step('install: every stock row, restock time and fee stays as it was, and the stock is kept on record first');
}

// 2. A shop that is already open or selling --------------------------------------------
const loud = {
  'approved and hidden': `update public.restaurants set onboarding_status='approved' where id='${draft}'`,
  'visible': `alter table public.restaurants disable trigger user; update public.restaurants set is_active=true where id='${draft}'; alter table public.restaurants enable trigger user`,
  'one product on sale': `update public.menu_items set is_available=true where restaurant_id='${draft}'`,
  'one product with a restock time': `update public.menu_items set restock_at=now()+interval '1 hour' where restaurant_id='${draft}'`,
  'a sample with a login': `insert into public.merchant_staff(profile_id,restaurant_id,staff_role) select id,'${market}','owner' from public.users limit 1`,
  'a sample made visible': `alter table public.restaurants disable trigger user; update public.restaurants set is_active=true where id='${market}'; alter table public.restaurants enable trigger user`,
};
for (const change of Object.values(loud)) rehearse(`${fresh}${samples}${quiet}${change};\n${INSTALL}`, /EXISTING_SHOPS/);
rehearse(`${fresh}${samples}${quiet}insert into public.restaurants(id,slug,name,cover_image,zone,vertical_id,is_active,is_open,onboarding_status) values(gen_random_uuid(),'install-check-grill','install-check-grill','','naama','food',false,false,'approved');\n${INSTALL}`);
step(`install: stops and changes nothing for a shop that is ${Object.keys(loud).join(', ')}; a restaurant is no reason to stop`);

// 3. Undo and install again beside two approved shops --------------------------------------
const [admin, owner, chemistOwner] = [randomUUID(), randomUUID(), randomUUID()];
const people = `insert into auth.users(id,instance_id,aud,role,email,encrypted_password,email_confirmed_at,created_at,updated_at,is_anonymous)
    select u,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',u||'@example.test','',now(),now(),now(),false from unnest(array['${admin}','${owner}','${chemistOwner}']::uuid[]) u;
  insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at,secret) values(gen_random_uuid(),'${admin}','totp','verified',now(),now(),'x');
  update public.users set role='admin' where id='${admin}'; insert into private.platform_owners(user_id) values('${admin}');
  delete from public.delivery_fee_rules where vertical_id in ('grocery','pharmacy');
  insert into public.delivery_fee_rules(zone_id,vertical_id,base_fee,per_km_fee,min_fee,free_over) select zone_id,v,base_fee,0,min_fee,null from public.delivery_fee_rules,unnest(array['grocery','pharmacy']) v where vertical_id='food';
  update public.verticals set is_active=true,launch_stage='private' where id in ('grocery','pharmacy');\n`;
const shopOf = (service, name) => `(select id from public.restaurants where name='${name}' and vertical_id='${service}')`;
const [store, pharmacy] = ['Made-up undo store', 'Made-up undo pharmacy'];
function approved(service, name, who, kind, papers) {
  const id = shopOf(service, name);
  return `${as(admin)}select public.admin_onboard_shop_on_the_spot('${service}','${who}','owner','Met at the counter','${name}','01000000000','naama',27.9107,34.3305,'Behind the made-up market','wallet','Made-up Owner','01000000000');
    ${as(who)}select public.accept_partner_terms(${id},'2026-12-30-merchant-v2');
    insert into public.menu_sections(restaurant_id,name) values(${id},'Shelf');
    insert into public.menu_items(restaurant_id,section_id,name,price_egp) select r.id,s.id,n,20 from public.restaurants r join public.menu_sections s on s.restaurant_id=r.id,unnest(array['On sale','Paused','Off sale','Never reviewed']) n where r.id=${id};
    ${papers.map(doc => `insert into storage.objects(bucket_id,name) values('kyc','${who}/restaurant-${doc}-1.png'); insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status,reviewed_by) values('restaurant',${id},'${doc}','${who}/restaurant-${doc}-1.png','approved','${admin}');`).join('\n')}
    ${as(admin)}select public.admin_decide_service_papers('${service}',array[${papers.map(doc => `'${doc}'`)}]::text[]);
    ${papers.length ? `select public.admin_sign_off_pharmacy(${id},'Folder 1');` : ''}
    select public.admin_review_products(${id},(select jsonb_agg(jsonb_build_object('id',i.id,'version',private.product_version(i.id))) from public.menu_items i where i.restaurant_id=${id} and i.name<>'Never reviewed'),'${kind}');
    ${as(who)}select public.merchant_set_menu_item_available(i.id,true) from public.menu_items i where i.restaurant_id=${id} and i.name='On sale';
    select public.merchant_set_menu_item_available(i.id,false,null,45) from public.menu_items i where i.restaurant_id=${id} and i.name='Paused';
    ${as(admin)}select public.approve_restaurant(${id},'approve');
    ${as(who)}update public.restaurants set is_open=true where id=${id};\n`;
}
const both = people + approved('grocery', store, owner, 'food_drink', []) + approved('pharmacy', pharmacy, chemistOwner, 'hygiene', ['pharmacy_license', 'pharmacist_license']);
const state = `select string_agg(vertical_id||' '||onboarding_status||' '||is_active||' '||is_open,', ' order by vertical_id) from public.restaurants where name in ('${store}','${pharmacy}')`;
const shelf = `select string_agg(i.name||' '||i.is_available||' '||(i.restock_at is not null),', ' order by i.name) from public.menu_items i where i.restaurant_id=${shopOf('grocery', store)}`;
const reopened = `${as(admin)}select public.approve_restaurant(${shopOf('grocery', store)},'approve'); select public.approve_restaurant(${shopOf('pharmacy', pharmacy)},'approve');
  ${as(owner)}update public.restaurants set is_open=true where id=${shopOf('grocery', store)};${as(chemistOwner)}update public.restaurants set is_open=true where id=${shopOf('pharmacy', pharmacy)};\n`;
{
  const seen = say(code) + say(triggers), kept = say(stock) + say(fees) + say(records);
  const out = rehearse(`${UNDO}${seen}${INSTALL}${both}${say(state)}${say(shelf)}${kept}${seen}
    ${as()}${UNDO}${say(state)}${kept}${seen}
    ${say(`select string_agg(vertical_id||' '||onboarding_status||' '||is_active||' '||is_open,', ' order by vertical_id) from private.shop_snapshots where reason='before undoing 333' and is_active`)}
    ${INSTALL}${say(state)}${kept}${seen}${reopened}${say(state)}${say(shelf)}`);
  const [plainCode, plainTriggers, open, products, s1, f1, r1, code1, triggers1, undone, s2, f2, r2, code2, triggers2, noted, again, s3, f3, r3, code3, triggers3, back, productsBack] = out;
  assert.equal(open, 'grocery approved true true, pharmacy approved true true');
  assert.equal(products, 'Never reviewed false false, Off sale false false, On sale true false, Paused false true');
  assert.equal(undone, 'grocery submitted false false, pharmacy submitted false false');
  assert.deepEqual([s2, f2, r2], [s1, f1, r1], 'undo: stock, restock times, fees, decisions, sign-offs and reviews');
  assert.deepEqual([code2, triggers2], [plainCode, plainTriggers], 'undo: every function and trigger is the older one');
  assert.notEqual(code1, plainCode);
  assert.equal(noted, open, 'how they looked is on record');
  step('undo: both shops are hidden and wait for approval; every stock row, restock time, fee, decision, sign-off and review is still there');
  assert.equal(again, undone);
  assert.deepEqual([s3, f3, r3, code3, triggers3], [s1, f1, r1, code1, triggers1], 'installed again');
  assert.deepEqual([back, productsBack], [open, products]);
  step('install again: the kept reviews and sign-off count, and both shops open after a new approval and their owner’s tap');
}

// 4. What changed while it was undone -------------------------------------------------------
{
  const mine = name => `restaurant_id=${shopOf('grocery', store)} and name='${name}'`;
  const [voided, sellable] = rehearse(`${both}${as()}${UNDO}update public.menu_items set name='Off sale tablets' where ${mine('Off sale')};\n${INSTALL}
    ${say(`select private.product_reviewed(id) from public.menu_items where ${mine('Off sale tablets')}`)}${say(`select private.product_reviewed(id) from public.menu_items where ${mine('On sale')}`)}`);
  assert.deepEqual([voided, sellable], ['false', 'true']);
  rehearse(`${both}${as()}${UNDO}update public.menu_items set name='On sale tablets' where ${mine('On sale')};\n${INSTALL}`, /EXISTING_SHOPS/);
  rehearse(`${both}${as()}${UNDO}update public.menu_items set is_available=true where ${mine('Never reviewed')};\n${INSTALL}`, /EXISTING_SHOPS/);
  step('install again: a product changed meanwhile needs a new review, and one on sale without a review stops the install');
}

// 5. The samples’ stock, and records that outlive a product ------------------------------------
{
  const mine = `select string_agg(i.name||' '||i.is_available||' '||coalesce(i.restock_at::text,'-'),', ' order by i.id) from public.menu_items i where i.restaurant_id in ('${market}','${chemist}')`;
  const [was, touched, restored] = rehearse(`${fresh}${samples}${say(mine)}${INSTALL}update public.menu_items set sort_order=sort_order+1 where restaurant_id in ('${market}','${chemist}');\n${say(mine)}${UNDO}${say(mine)}`);
  assert.notEqual(touched, was);
  assert.equal(restored, was);
  const [reviews, left] = rehearse(`${both}${as()}${say(`select count(*) from private.product_reviews where restaurant_id=${shopOf('grocery', store)}`)}
    create temp table gone as select id from public.menu_items where restaurant_id=${shopOf('grocery', store)} and name='Off sale';
    delete from public.menu_items where id in (select id from gone);
    ${say(`select count(*) from private.product_reviews where restaurant_id=${shopOf('grocery', store)}`)}`);
  assert.deepEqual([reviews, left], ['3', '3']);
  step('undo gives the samples their earlier stock and restock times back; a review stays on record after its product is deleted');
}
// Rehearse upgrading from 336 with two open shops that no longer qualify.
{
  const groceryId = shopOf('grocery', store), pharmacyId = shopOf('pharmacy', pharmacy);
  const audit = say(state) + say(stock) + say(records) + say(`select count(*) from private.shop_snapshots
    where restaurant_id in (${groceryId},${pharmacyId}) and is_open and reason in ('Cash disabled before 337','Invalid pharmacy licence before 337')`);
  const [before, qty, paused, kept, decisions, snapshots, ...rolledBack] = rehearse(`${both}${as()}
    update public.restaurants set accepts_cash=false where id=${groceryId};
    update public.kyc_documents set status='rejected' where id=private.latest_licence(${pharmacyId});
    ${say(state)}${say(stock)}
    \\i supabase/migrations/337_service_readiness.sql
    ${audit}
    ${UNDO_337}
    ${audit}`, null, UNDO_337);
  assert.equal(before, 'grocery approved true true, pharmacy approved true true');
  assert.equal(paused, 'grocery approved true false, pharmacy submitted false false');
  assert.equal(kept, qty);
  assert.equal(snapshots, '2');
  assert.deepEqual(rolledBack, [paused, kept, decisions, snapshots]);
  step('337 pauses existing shops with missing cash or licence approval and rollback preserves the pauses, records and stock');
}
// Use an operator who already has an approved, independently owned store.
// Exercise the pickup with the actual staff, payout and publication triggers.
{
  const site = randomUUID();
  const check = say(`select onboarding_status||' '||is_active||' '||is_open from public.restaurants where id='${site}'`);
  const registered = say(`select registration_current from public.admin_store_pickups() where restaurant_id='${site}'`);
  const independent = say(`select s.staff_role::text from public.merchant_staff s
    where s.profile_id='${owner}' and s.restaurant_id=${shopOf('grocery', store)}`);
  const result = rehearse(`${people}${approved('grocery', store, owner, 'food_drink', [])}${as()}
    insert into public.restaurants(id,slug,name,cover_image,zone,merchant_type,commission_pct,vertical_id,
      onboarding_status,is_active,is_open,accepts_cash)
      select '${site}','sharm-eats-market-'||replace(z::text,'_','-'),'Made-up pickup','',z,'own_brand',100,
        'grocery','draft',false,false,true from public.resolve_zone_nearest(public.st_point(34.3305,27.9107,4326)::public.geography) as resolved(z);
    insert into public.menu_sections(id,restaurant_id,name) values('${site}','${site}','Shelf');
    insert into public.menu_items(id,restaurant_id,section_id,name,price_egp,is_available)
      values('${site}','${site}','${site}','Rice',20,false);
    ${as(admin)}
    ${say(`select operator_profile_id from public.admin_store_operator('${owner}@example.test')`)}
    select public.admin_register_store_pickup('${site}','${owner}','partner','Test reference',27.9107,34.3305,'Loading bay','01000000000');
    ${registered}${check}
    select public.admin_set_store_pickup_payee('${site}','Made-up company','01000000001',null,null);
    select public.admin_review_products('${site}',jsonb_build_array(jsonb_build_object('id','${site}',
      'version',private.product_version('${site}'))),'food_drink');
    ${as(owner)}select public.accept_partner_terms('${site}','2026-12-31-merchant-v3');
    select public.merchant_set_menu_item_available('${site}',true);
    ${as(admin)}select public.approve_restaurant('${site}','approve');
    ${check}
    ${as(owner)}update public.restaurants set is_open=true where id='${site}';
    ${check}${independent}
    ${as()}update public.restaurants set is_open=false,is_active=false where id='${site}';
    ${UNDO_PICKUPS}
    ${say(`select count(*) from private.store_pickup_registrations where restaurant_id='${site}'`)}
    ${independent}`, null, '');
  assert.deepEqual(result, [owner, 'true', 'submitted false false', 'approved true false', 'approved true true', 'owner', '1', 'owner']);
  step('a linked operator can stock and open an approved pickup without losing their independent shop or its ownership');
}
assert.equal(sql(`select to_regprocedure('private.assert_service_ready(public.restaurants)') is not null`), 't', '333 is still installed');
assert.equal(sql(`select to_regprocedure('private.opening_checklist(public.restaurants)') is not null`), 't', '334 is still installed');
assert.equal(sql(`select to_regprocedure('public.admin_sign_off_pharmacy(uuid,text,uuid)') is not null`), 't', '337 is still installed');
console.log(`PASS ${checks} install and undo checks, all rolled back`);
