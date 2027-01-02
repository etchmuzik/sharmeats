// One link to a working login, and restaurants that open by themselves, against
// a real local Supabase with made-up people. Refuses anything but this computer.
//
//   bash scripts/staging-local-up.sh, with authenticator codes on, then
//   STACK_DIR=<stack> DENO=deno node scripts/qa/partner-join-stack.mjs          run the checks
//   STACK_DIR=<stack> DENO=deno node scripts/qa/partner-join-stack.mjs --serve  keep the gateway up
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { account, anon, API, call, rpc, service, sql, withAuthenticator } from './service-approval-lib.mjs';

const GATEWAY = 54340;
const functions = { 'partner-join': 54341, 'partner-start': 54342 };
let logs = '';
const children = Object.entries(functions).map(([name, port]) => {
  const child = spawn(process.env.DENO ?? 'deno', ['run', '--allow-net', '--allow-env', `supabase/functions/${name}/index.ts`], {
    env: { ...process.env, DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${port}`, SUPABASE_URL: API, SUPABASE_ANON_KEY: anon, SUPABASE_SERVICE_ROLE_KEY: service, NO_PROXY: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => { logs += d; }); child.stderr.on('data', d => { logs += d; });
  return child;
});
const gateway = http.createServer((req, res) => {
  const name = /^\/functions\/v1\/([\w-]+)/.exec(req.url)?.[1];
  if (name && !functions[name]) { res.writeHead(404).end(); return; }
  const out = http.request({ host: '127.0.0.1', port: name ? functions[name] : 54321, path: req.url, method: req.method, headers: req.headers }, back => { res.writeHead(back.statusCode, back.headers); back.pipe(res); });
  out.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(out);
}).listen(GATEWAY, '127.0.0.1');
const stop = () => { children.forEach(c => c.kill()); gateway.close(); };
process.on('exit', stop);

const ask = async (name, body, token = anon) => {
  const res = await fetch(`http://127.0.0.1:${GATEWAY}/functions/v1/${name}`, { method: 'POST', headers: { apikey: anon, authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
};
for (const [name, status] of [['partner-join', 401], ['partner-start', 410]]) {
  for (let i = 0; ; i++) {
    if (await ask(name, {}).then(r => r.status, () => 0) === status) break;
    assert.ok(i < 300, `${name} did not start\n${logs.slice(-2000)}`); await sleep(300);
  }
}

const run = String(Date.now()).slice(-6);
let next = 0;
/** Someone who just confirmed this number with the code. */
const person = async (phone = `2010${run}${String(next++).padStart(2, '0')}`) => {
  const password = randomBytes(12).toString('hex');
  const { id } = await call(service, '/auth/v1/admin/users', { phone, password, phone_confirm: true, email: `p${phone}@example.test`, email_confirm: true });
  // The local stack sends no codes, so this session starts with an email instead.
  const session = await call(anon, '/auth/v1/token?grant_type=password', { email: `p${phone}@example.test`, password });
  return { id, phone: `+${phone}`, token: session.access_token };
};
const boss = await account('boss'); sql(`update public.users set role='admin' where id='${boss.id}'`); await withAuthenticator(boss);
const plain = await account('nocode'); sql(`update public.users set role='admin' where id='${plain.id}'`);
if (process.argv.includes('--serve')) {
  console.log(JSON.stringify({ gateway: `http://127.0.0.1:${GATEWAY}`, email: boss.email, password: boss.password, secret: boss.secret, run }));
  await new Promise(() => {});
}

// As on the live service since December 30: a restaurant's papers can come later.
sql(`insert into public.platform_settings(key,value) values('restaurant_papers_required','false') on conflict (key) do update set value='false'`);

const zone = sql('select id from public.zones where is_active order by id limit 1');
const driver = (more = {}) => ({ kind: 'driver', details: { name: 'Fixture Driver', vehicle: 'motorbike', plate: 'QA 123', licensed: true, consent: true, ...more } });
const shop = (name, kind = 'restaurant', more = {}) => ({ kind, details: { name: 'Fixture Owner', shop: name, area: zone, lat: 27.9158, lng: 34.3300, address: '', consent: true, ...more } });
const join = (body, who) => ask('partner-join', body, who.token);
const start = async (made, dashboard = true) => {
  assert.equal(made.status, 200, JSON.stringify(made));
  const login = await ask('partner-start', { token: made.token });
  assert.equal(login.status, 200, JSON.stringify(login));
  return dashboard ? { ...login, token: (await call(anon, '/auth/v1/token?grant_type=password', { email: login.login, password: login.password })).access_token } : login;
};
const refused = async (work, code) => { const r = await work; assert.equal(r.error, code, JSON.stringify(r)); assert.equal('token' in r, false); };
const fails = (work, message) => assert.rejects(work, e => e.message.includes(message) || assert.fail(`${message}, not ${e.message}`));
const flip = (key, on) => rpc(boss, 'admin_set_partner_switch', { p_key: key, p_on: on });
const boardShop = async id => (await rpc(boss, 'admin_partner_board')).shops.find(s => s.id === id);
const sweep = () => Number(sql('select private.open_ready_restaurants()'));
const settle = id => { sweep(); sql(`update private.self_opening set ready_since=now()-interval '31 minutes' where restaurant_id='${id}' and ready_since is not null`); };
const place = id => JSON.parse(sql(`select to_jsonb(x) from (select r.is_active,r.is_open,r.onboarding_status as status,s.held,s.stopped_why,s.opened_at is not null as opened from public.restaurants r left join private.self_opening s on s.restaurant_id=r.id where r.id='${id}') x`));
const owned = login => sql(`select restaurant_id from public.merchant_staff m join auth.users a on a.id=m.profile_id where a.email='${login}'`);
const dishes = (id, prices = [60, 80, 120, 150, 90]) => sql(`with s as (insert into public.menu_sections(restaurant_id,name) values('${id}','Menu '||gen_random_uuid()) returning id)
  insert into public.menu_items(restaurant_id,section_id,name,price_egp,is_available) select '${id}',s.id,'Dish '||n||'-'||p,p,true from s, unnest(array[${prices}]) with ordinality x(p,n)`);
let wallets = 0;
const finishDetails = async (owner, id) => {
  await rpc(owner, 'accept_partner_terms', { p_restaurant_id: id, p_terms_version: '2026-12-30-merchant-v2' });
  await rpc(owner, 'submit_partner_payout', { p_restaurant_id: id, p_holder: 'Fixture Owner', p_wallet: `011${run}${String(wallets++).padStart(2, '0')}`, p_bank_name: null, p_iban: null });
};
/** Signs up, signs in and fills in everything an owner has to. */
const complete = async (name, prices) => {
  const owner = await start(await join(shop(name), await person()));
  const id = owned(owner.login);
  await finishDetails(owner, id); dishes(id, prices);
  return { owner, id };
};
let passed = 0;
const check = async (name, work) => { await work(); passed++; console.log(`ok ${name}`); };

try {
  await check('the switches start where nothing changes, and only an admin moves them', async () => {
    assert.deepEqual(await call(anon, '/rest/v1/rpc/partner_rules', {}), { driver_papers_first: true, cook_papers_first: true });
    const { switches } = await rpc(boss, 'admin_partner_board');
    assert.deepEqual(switches, { partners_open_themselves: false, driver_papers_first: true, cook_papers_first: true });
    await fails(rpc(plain, 'admin_set_partner_switch', { p_key: 'partners_open_themselves', p_on: true }), 'MFA_REQUIRED');
    await fails(rpc(plain, 'admin_set_partner_switch', { p_key: 'driver_papers_first', p_on: false }), 'MFA_REQUIRED');
    await rpc(plain, 'admin_set_partner_switch', { p_key: 'partners_open_themselves', p_on: false }); // stopping needs no code
    const customer = await account('customer');
    for (const [name, args] of [['admin_set_partner_switch', { p_key: 'partners_open_themselves', p_on: false }], ['admin_partner_board', {}],
      ['admin_hide_partner', { p_restaurant_id: customer.id }], ['admin_record_papers_seen', { p_kind: 'driver', p_id: customer.id, p_note: 'seen' }]]) {
      await assert.rejects(rpc(customer, name, args));
    }
    await fails(flip('driver_cod_limit_mode', false), 'UNKNOWN_SWITCH');
    for (const f of ['partner_join_begin', 'partner_join_finish']) await assert.rejects(rpc(customer, f, {}), /permission denied|Could not find/);
  });

  await check('only a confirmed number can join, and nothing half filled in', async () => {
    await refused(ask('partner-join', driver()), 'phone_not_confirmed');
    await refused(join(driver(), await account('email-only')), 'phone_not_confirmed');
    const foreign = await person(`4479${run}10`);
    await refused(join(driver(), foreign), 'phone_not_confirmed');
    const p = await person();
    for (const bad of [driver({ consent: false }), driver({ licensed: false }), driver({ plate: '' }), driver({ vehicle: 'bicycle' }), driver({ name: 'x' }), { kind: 'home_cook', details: driver().details },
      shop('', 'restaurant'), shop('Fixture Grill', 'restaurant', { area: 'nowhere' })]) await refused(join(bad, p), 'join_invalid');
    await refused(join(shop('Fixture Grill', 'restaurant', { lat: 30, lng: 31 }), p), 'geo_out_of_area');
    await refused(join(shop('Fixture Grill', 'restaurant', { lat: null, lng: null }), p), 'location_required');
    assert.equal(sql(`select count(*) from private.partner_joins where phone='${p.phone}'`), '0');
  });

  await check('a driver gets a login from the link, and with papers first still waits', async () => {
    const p = await person();
    const made = await join(driver(), p);
    assert.deepEqual([made.status, made.kind, made.waits], [200, 'driver', true]);
    assert.match(made.token, /^[0-9a-f]{40}$/);
    // A lost reply: the same person asks again and gets a new link to the same login.
    const again = await join(driver(), p);
    assert.equal(again.status, 200); assert.notEqual(again.token, made.token);
    assert.equal((await ask('partner-start', { token: made.token })).error, 'link_ended');
    const login = await start(again);
    assert.equal(login.login, `0${p.phone.slice(3)}@sharmeats.com`);
    assert.equal((await rpc(login, 'my_driver_state'))[0].state, 'pending');
    assert.equal(sql(`select count(*) from public.drivers where phone='${p.phone}'`), '1');
    await refused(join(driver(), p), 'account_exists'); // signed in once: no new password from here
  });

  await check('papers later: a new driver can work at once, a refused paper stops them, a pause too', async () => {
    const old = await start(await join(driver(), await person()));
    await flip('driver_papers_first', false);
    assert.equal((await rpc(old, 'my_driver_state'))[0].state, 'pending', 'nobody already waiting starts by surprise');
    const p = await person();
    const made = await join(driver(), p);
    assert.equal(made.waits, false);
    const login = await start(made);
    const id = sql(`select id from public.drivers where phone='${p.phone}'`);
    const state = async () => (await rpc(login, 'my_driver_state'))[0].state;
    assert.equal(await state(), 'verified');
    const row = (await rpc(boss, 'admin_partner_board')).drivers.find(d => d.id === id);
    assert.deepEqual([row.can_work, row.papers_checked, row.papers_seen_at, row.signed_in], [true, false, null, true]);
    await rpc(boss, 'admin_set_driver_state', { p_driver_id: id, p_verified: null, p_active: false });
    assert.equal(await state(), 'suspended');
    await rpc(boss, 'admin_set_driver_state', { p_driver_id: id, p_verified: null, p_active: true });
    assert.equal(await state(), 'verified');
    sql(`insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status) values('driver','${id}','driving_license','${id}/driver-driving_license-1.jpg','rejected')`);
    assert.equal(await state(), 'pending');
    await fails(rpc(boss, 'admin_set_driver_state', { p_driver_id: id, p_verified: true, p_active: true }), 'KYC_INCOMPLETE');
    sql(`delete from public.kyc_documents where subject_id='${id}'`);
    // Back to papers first: they stop, until someone saw the papers. A new plate needs a new look.
    await flip('driver_papers_first', true);
    assert.equal(await state(), 'pending');
    await fails(rpc(plain, 'admin_record_papers_seen', { p_kind: 'driver', p_id: id, p_note: 'Saw all three' }), 'MFA_REQUIRED');
    await rpc(boss, 'admin_record_papers_seen', { p_kind: 'driver', p_id: id, p_note: 'Saw all three' });
    assert.equal(await state(), 'verified');
    sql(`update public.drivers set plate='NEW 9' where id='${id}'`);
    assert.equal(await state(), 'pending');
  });

  await check('someone the team said no to waits for the team', async () => {
    await flip('driver_papers_first', false);
    const p = await person();
    sql(`insert into public.driver_applications(full_name,phone,vehicle,status) values('Fixture','${p.phone}','scooter','rejected')`);
    assert.equal((await join(driver(), p)).waits, true);
    assert.equal(sql(`select is_verified from public.drivers where phone='${p.phone}'`), 'f');
  });

  await check('a driver who comes back with the same number hears how things stand now', async () => {
    await flip('driver_papers_first', true);
    const p = await person();
    assert.equal((await join(driver(), p)).waits, true);
    const id = sql(`select id from public.drivers where phone='${p.phone}'`);
    await flip('driver_papers_first', false);
    assert.equal((await join(driver(), p)).waits, true, 'not let in yet');
    await rpc(boss, 'admin_set_driver_state', { p_driver_id: id, p_verified: true, p_active: true });
    assert.equal((await join(driver(), p)).waits, false, 'let in since');
    sql(`insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path,status) values('driver','${id}','driving_license','${id}/driver-driving_license-1.jpg','rejected')`);
    assert.equal((await join(driver(), p)).waits, true, 'a paper was refused since');
    sql(`delete from public.kyc_documents where subject_id='${id}'`);
    assert.equal(sql(`select count(*) from public.drivers where phone='${p.phone}'`), '1');
  });

  await check('one number can be a driver and an owner, and an account made elsewhere is never taken over', async () => {
    const p = await person();
    assert.equal((await join(driver(), p)).status, 200);
    assert.equal((await join(shop(`Bothways ${run}`), p)).status, 200);
    const q = await person();
    await call(service, '/auth/v1/admin/users', { email: `owner-${q.phone.slice(1)}@owners.sharmeats.online`, password: randomBytes(9).toString('hex'), email_confirm: true });
    await refused(join(shop(`Takenplace ${run}`), q), 'account_exists');
    assert.equal(sql(`select count(*) from public.restaurants where name='Takenplace ${run}'`), '0');
  });

  await check('a listing we already have is not signed up twice', async () => {
    const name = sql(`select name from public.restaurants where vertical_id='food' and merchant_type='third_party' and onboarding_status='live' limit 1`) || (await complete(`Zafferano ${run}`), `Zafferano ${run}`);
    await refused(join(shop(` ${name.toUpperCase()} Restaurant `), await person()), 'already_listed');
  });

  await check('an owner who types a shorter name is led to the listing we prepared, and can say it is another place', async () => {
    const name = `Tamarisk ${run}`, prepared = randomUUID();
    sql(`insert into public.restaurants(id,slug,name,cover_image,zone,vertical_id,merchant_type,phone,is_active,is_open,onboarding_status)
      values('${prepared}','tamarisk-${run}','${name} Grill House','','${zone}','food','third_party','010${run}77',false,false,'live')`);
    const p = await person();
    const asked = await join(shop(name), p);
    assert.deepEqual([asked.status, asked.error, asked.places], [409, 'maybe_listed', [{ name: `${name} Grill House`, area: zone }]]);
    assert.equal(sql(`select count(*) from private.partner_joins where phone='${p.phone}'`), '0');
    // The phone on the listing finds it too, whatever was typed. A store isn’t asked.
    assert.equal((await join(shop(`Marjoram ${run}`), await person(`2010${run}77`))).places?.[0]?.name, `${name} Grill House`);
    assert.equal((await join(shop(name, 'grocery'), await person())).status, 200);
    // Another place goes on, and doesn't open by itself.
    const owner = await start(await join(shop(name, 'restaurant', { different: true }), p)), id = owned(owner.login);
    assert.notEqual(id, prepared);
    assert.equal(sql(`select 'similar_name'=any(private.opening_doubts(r)) from public.restaurants r where id='${id}'`), 't');
    assert.equal(sql(`select count(*) from public.merchant_staff where restaurant_id='${prepared}'`), '0');
    // Once it has an owner nobody is pointed to it.
    sql(`insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values('${boss.id}','${prepared}','owner')`);
    assert.equal((await join(shop(`${name} Grill`), await person())).status, 200);
    sql(`delete from public.merchant_staff where restaurant_id='${prepared}'`);
  });

  await check('a complete restaurant waits for a tap while the switch is off, and says so once', async () => {
    const { id } = await complete(`Bluewhale ${run}`);
    assert.equal((await boardShop(id)).opens_itself, false, 'the board must show manual approval before the first sweep');
    settle(id); assert.equal(sweep(), 0); sweep();
    assert.deepEqual(place(id), { is_active: false, is_open: false, status: 'submitted', held: ['switched_off'], stopped_why: null, opened: false });
    assert.equal(sql(`select coalesce(sum(hits),0) from private.activity_feed where line like '%Bluewhale ${run}%waits for you'`), '1');
    sql(`update private.self_opening set stopped_at=now() where restaurant_id='${id}'`);
  });

  await flip('partners_open_themselves', true);
  await check('it opens by itself once everything is in and half an hour is quiet, closed until the owner opens it', async () => {
    const owner = await start(await join(shop(`Coralgarden ${run}`), await person()));
    const id = owned(owner.login);
    const missing = async () => (await boardShop(id)).missing;
    assert.equal((await boardShop(id)).opens_itself, true);
    assert.deepEqual(await missing(), ['terms', 'payout', 'dishes']);
    settle(id); assert.equal(sweep(), 0);
    const list = await rpc(owner, 'partner_onboarding_checklist', { p_restaurant_id: id });
    assert.deepEqual([list.opens_itself, list.dishes_needed, list.priced_items], [true, 5, 0]);
    await finishDetails(owner, id); dishes(id, [60, 80, 120, 150]);
    settle(id); assert.equal(sweep(), 0); assert.deepEqual(await missing(), ['dishes']);
    dishes(id, [70]);
    sweep(); assert.equal(place(id).is_active, false, 'not while it is being written');
    settle(id); sql(`update public.menu_items set price_egp=75 where restaurant_id='${id}' and price_egp=70`);
    assert.equal(sweep(), 0, 'a change starts the half hour again');
    settle(id);
    sql(`update public.restaurants set geo=st_setsrid(st_makepoint(34.331,27.916),4326)::geography where id='${id}'`);
    assert.equal(sweep(), 0, 'a different valid pickup pin restarts the half hour');
    settle(id);
    sql(`update public.restaurants set payout_holder='Fixture Manager' where id='${id}'`);
    assert.equal(sweep(), 0, 'new valid payout details restart the half hour');
    settle(id); assert.equal(sweep(), 1);
    assert.deepEqual(place(id), { is_active: true, is_open: false, status: 'approved', held: [], stopped_why: null, opened: true });
    assert.equal(sql(`select count(*) from private.activity_feed where line like '%Coralgarden ${run}% opened by itself%' and urgent`), '1');
    await call(owner.token, `/rest/v1/restaurants?id=eq.${id}&select=id`, { is_open: true }, 'PATCH');
    assert.equal(place(id).is_open, true);
    // One press hides it, and it stays hidden.
    await rpc(plain, 'admin_hide_partner', { p_restaurant_id: id });
    settle(id); assert.equal(sweep(), 0);
    assert.deepEqual([place(id).is_active, place(id).is_open, place(id).stopped_why], [false, false, 'hidden']);
    assert.ok((await rpc(boss, 'admin_partner_board')).shops.some(s => s.id === id && s.stopped_why === 'hidden'));
  });

  await check('an owner can not open it early, nor anyone else', async () => {
    const { owner, id } = await complete(`Lionfish ${run}`);
    await call(owner.token, `/rest/v1/restaurants?id=eq.${id}&select=id`, { is_active: true }, 'PATCH').catch(() => {});
    await call(owner.token, `/rest/v1/restaurants?id=eq.${id}&select=id`, { onboarding_status: 'approved' }, 'PATCH').catch(() => {});
    assert.deepEqual([place(id).is_active, place(id).status], [false, 'submitted']);
    await fails(rpc(owner, 'approve_restaurant', { p_restaurant_id: id, p_decision: 'approve' }), 'NOT_AUTHORIZED');
    assert.throws(() => sql(`update public.restaurants set onboarding_status='approved',is_active=true where id='${id}'`), /AUTH|AUTHORIZED/);
    await assert.rejects(rpc(owner, 'open_ready_restaurants'));
  });

  for (const [what, name, prices, spoil, held] of [
    ['a copy of a name', `Marjan ${run}`, undefined, id => sql(`insert into public.restaurants(slug,name,cover_image,zone,vertical_id,merchant_type,onboarding_status,commission_pct) values('m-${run}','Marjan ${run} Naama','','${zone}','food','third_party','draft',15)`), 'similar_name'],
    ['a test name', `Test Oysterbay ${run}`, undefined, () => {}, 'test_words'],
    ['a price of 1', `Seahorse ${run}`, [60, 70, 80, 90, 1], () => {}, 'odd_price'],
    ['a price of 9000', `Stingray ${run}`, [60, 70, 80, 90, 9000], () => {}, 'odd_price'],
    ['a payout that is already someone else’s', `Parrotfish ${run}`, undefined, id => sql(`update public.restaurants set payout_wallet=(select payout_wallet from public.restaurants where name='Lionfish ${run}') where id='${id}'`), 'shared_payout'],
  ]) await check(`${what} waits for a person`, async () => {
    const { id } = await complete(name, prices); spoil(id);
    settle(id); sweep();
    assert.deepEqual([place(id).is_active, place(id).held], [false, [held]]);
    // The tap still works.
    if (held === 'test_words') { await rpc(boss, 'approve_restaurant', { p_restaurant_id: id, p_decision: 'approve' }); assert.equal(place(id).is_active, true); }
  });

  await check('a restaurant that was already ours, claimed, hidden or refused never opens by itself', async () => {
    const { id } = await complete(`Nudibranch ${run}`);
    await rpc(boss, 'approve_restaurant', { p_restaurant_id: id, p_decision: 'reject', p_reason: 'Wrong menu' });
    sql(`update public.restaurants set onboarding_status='submitted' where id='${id}'`);
    settle(id); sweep(); assert.deepEqual([place(id).is_active, place(id).stopped_why], [false, 'rejected']);
    assert.equal(sql(`select count(*) from private.self_opening s join public.restaurants r on r.id=s.restaurant_id where r.onboarding_status in ('draft','live')`), '0');
    // An old listing linked to its owner at the counter.
    const old = sql(`insert into public.restaurants(slug,name,cover_image,zone,geo,vertical_id,merchant_type,onboarding_status,commission_pct) values('o-${run}','Oldwreck ${run}','','${zone}','SRID=4326;POINT(34.33 27.9158)','food','third_party','draft',15) returning id`);
    const u = await account('owner');
    await rpc(boss, 'admin_onboard_restaurant_on_the_spot', { p_owner_profile_id: u.id, p_owner_role: 'owner', p_proof_reference: 'Saw the lease', p_restaurant_id: old });
    assert.equal(sql(`select count(*) from private.self_opening where restaurant_id='${old}'`), '0');
    const v = await account('owner');
    const made = await rpc(boss, 'admin_onboard_restaurant_on_the_spot', { p_owner_profile_id: v.id, p_owner_role: 'owner', p_proof_reference: 'Saw the lease', p_name: `Newreef ${run}`, p_phone: '01099887766', p_zone: zone, p_lat: 27.9158, p_lng: 34.33 });
    assert.equal(sql(`select count(*) from private.self_opening where restaurant_id='${made}'`), '1');
  });

  await check('counter shops keep their own checklist even when restaurants open by themselves', async () => {
    for (const kind of ['grocery', 'pharmacy']) {
      const owner = await account('counter');
      const id = await rpc(boss, 'admin_onboard_shop_on_the_spot', {
        p_vertical_id: kind, p_owner_profile_id: owner.id, p_owner_role: 'owner', p_proof_reference: 'Met at the counter',
        p_name: `Counter ${kind} ${run}`, p_phone: '01000000000', p_zone: zone, p_address: 'Behind the market',
      });
      owner.token = (await call(anon, '/auth/v1/token?grant_type=password', { email: owner.email, password: owner.password })).access_token;
      const list = await rpc(owner, 'partner_onboarding_checklist', { p_restaurant_id: id });
      assert.equal(list.service, kind);
      assert.equal('opens_itself' in list || 'dishes_needed' in list, false);
      const before = await boardShop(id);
      assert.equal(before.opens_itself, false);
      assert.ok(before.missing.includes('dishes'));
      dishes(id, [50]);
      assert.ok(!(await boardShop(id)).missing.includes('dishes'), 'one product awaiting review is enough for the owner’s step');
    }
  });

  await check('at most five a day open by themselves', async () => {
    sql(`update private.self_opening set opened_at=now() where restaurant_id in (select restaurant_id from private.self_opening where stopped_at is not null or opened_at is null order by added_at limit 5)`);
    const { id } = await complete(`Wrasse ${run}`);
    settle(id); assert.equal(sweep(), 0);
    assert.deepEqual(place(id).held, ['many_today']);
    sql(`update private.self_opening set opened_at=null where opened_at is not null and stopped_at is null`);
    await flip('partners_open_themselves', false);
  });

  await check('a grocery and a pharmacy get their login, stay hidden and keep their reviews', async () => {
    for (const kind of ['grocery', 'pharmacy']) {
      const made = await join(shop(`Fixture ${kind} ${run}`, kind), await person());
      assert.deepEqual([made.kind, made.waits], ['restaurant', true]);
      const owner = await start(made);
      const id = owned(owner.login);
      assert.deepEqual(JSON.parse(sql(`select json_build_array(vertical_id,is_active,onboarding_status) from public.restaurants where id='${id}'`)), [kind, false, 'submitted']);
      assert.equal((await rpc(owner, 'partner_onboarding_checklist', { p_restaurant_id: id })).service, kind);
      assert.equal(sql(`select count(*) from private.self_opening where restaurant_id='${id}'`), '0');
      await fails(rpc(boss, 'approve_restaurant', { p_restaurant_id: id, p_decision: 'approve' }), '');
    }
  });

  await check('cooks: papers can wait only while the switch says so', async () => {
    const p = await person();
    const id = await rpc(p, 'kitchen_apply', { p_data: { name: 'Fixture Cook', area: 'Naama', bio: '', offers_meals: true, offers_chef: false } });
    const live = () => sql(`select private.kitchen_service_live('${id}','meals')`);
    const approve = checks => rpc(boss, 'kitchen_admin_approve_service', { p_id: id, p_service: 'meals', p_checks: checks });
    await fails(approve({ payment: true, terms: true }), 'SERVICE_CHECKS_REQUIRED');
    await flip('cook_papers_first', false);
    await fails(approve({ payment: true }), 'SERVICE_CHECKS_REQUIRED');
    await fails(approve({ payment: true, terms: true, identity: true, health_certificate: true, health_valid_until: '2020-01-01' }), 'HEALTH_CERTIFICATE_EXPIRED');
    await approve({ payment: true, terms: true }); assert.equal(live(), 't');
    await flip('cook_papers_first', true); assert.equal(live(), 'f');
    await approve({ payment: true, terms: true, identity: true, health_certificate: true, health_valid_until: '2099-01-01' }); assert.equal(live(), 't');
  });

  await check('one number is limited, and no secret or number reaches the logs', async () => {
    const p = await person();
    sql(`insert into private.partner_joins(asked_by,kind,phone,details,login,consent_at,finished_at) select '${p.id}','driver','${p.phone}','{}','x',now(),now() from generate_series(1,4)`);
    await refused(join(driver(), p), 'join_unavailable');
    assert.equal(logs.includes(p.phone.slice(3)), false); assert.equal(/[0-9a-f]{40}/.test(logs), false, logs);
  });
  console.log(`${passed} checks passed`);
} catch (error) { console.error(logs.slice(-1500)); throw error; } finally { stop(); }
process.exit(0);
