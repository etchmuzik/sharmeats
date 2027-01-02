// The admin and owner pages for a new pharmacy and grocery, clicked through in a
// real browser against the disposable local stack, with the real login function.
// Needs both dashboards built for the stack and started on 3002 and 3001, and
// admin-accounts served at FUNCTION_URL. Everyone and everything is made up.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { account, anon, API, call, code, rpc, sql, withAuthenticator } from './service-approval-lib.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const ADMIN = 'http://127.0.0.1:3002', OWNER = 'http://127.0.0.1:3001', OUT = process.env.OUT;
if (OUT) mkdirSync(OUT, { recursive: true });
let checks = 0;
const step = text => console.log(`ok ${++checks}  ${text}`);

const boss = await account('boss');
sql(`update public.users set role='admin' where id='${boss.id}'; insert into private.platform_owners(user_id) values('${boss.id}')`);
await withAuthenticator(boss);
const stages = sql(`select string_agg(id||launch_stage||is_active,',' order by id) from public.verticals`);
sql(`delete from private.service_paper_decisions; delete from public.delivery_fee_rules where vertical_id in ('grocery','pharmacy')`);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: process.env.CHROMIUM_PATH ? ['--no-sandbox'] : [] });
const errors = [], outside = [];
async function open(options) {
  // The built sites allow hosted addresses only; the stack is on loopback.
  const context = await browser.newContext({ bypassCSP: true, ...options });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await context.route(url => !['127.0.0.1', 'localhost'].includes(url.hostname) && !/^(data|blob):/.test(url.protocol), route => { outside.push(new URL(route.request().url()).hostname); return route.abort(); });
  return page;
}
const shot = async (page, name) => {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name}: no sideways scrolling`);
  if (OUT) await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: true });
};
/** Answers the next question the page asks. */
const answer = (page, text) => page.once('dialog', dialog => dialog.accept(text));

try {
  const admin = await open({ viewport: { width: 390, height: 844 } });
  // The login function runs on its own port; the page only sees its usual address.
  let issued;
  await admin.route('**/functions/v1/admin-accounts', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
    const reply = await fetch(process.env.FUNCTION_URL, { method: 'POST', headers: { authorization: request.headers().authorization, 'content-type': 'application/json' }, body: request.postData() });
    issued = await reply.json();
    return route.fulfill({ status: reply.status, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(issued) });
  });
  await admin.goto(`${ADMIN}/login`);
  await admin.getByLabel('Email').fill(boss.email);
  await admin.getByLabel('Password', { exact: true }).fill(boss.password);
  await admin.getByRole('button', { name: 'Sign in' }).click();
  await admin.getByLabel('Six-digit authenticator code').fill(code(boss.secret));
  await admin.getByRole('button', { name: 'Verify' }).click();
  await admin.waitForURL(`${ADMIN}/`);
  step('admin: signed in with a password and an authenticator code');

  const shops = {};
  for (const [service, label] of [['grocery', 'Grocery'], ['pharmacy', 'Pharmacy']]) {
    const name = `Made-up ${service} ${randomUUID().slice(0, 8)}`;
    await admin.goto(`${ADMIN}/onboard-now`);
    await admin.getByRole('button', { name: label, exact: true }).click();
    await admin.getByLabel('Shop name').fill(name);
    await admin.getByLabel('Area').selectOption('naama');
    await admin.getByLabel(/Street or landmark/).fill('Behind the made-up market');
    await admin.getByLabel('Full name').fill('Made-up Owner');
    await admin.getByLabel('Mobile (their login)').fill(`0100${String(randomBytes(4).readUInt32BE() % 1e7).padStart(7, '0')}`);
    await admin.getByLabel('How you checked them').fill('Met at the counter');
    await shot(admin, `admin-${service}-sign-up`);
    await admin.getByRole('button', { name: 'Generate login' }).click();
    await admin.getByRole('heading', { name: `${name} is linked` }).waitFor();
    const id = sql(`select id from public.restaurants where name='${name}'`);
    assert.equal(sql(`select vertical_id||' '||onboarding_status||' '||is_active||' '||is_open from public.restaurants where id='${id}'`), `${service} submitted false false`);
    shops[service] = { id, name, email: issued.email, profile: sql(`select profile_id from public.merchant_staff where restaurant_id='${id}'`) };
    assert.ok(issued.email && !issued.password, 'a link, not a password');
  }
  step('admin: a grocery and a pharmacy signed up at the counter, each with an owner login from the real function, both hidden');

  const openManagement = () => admin.getByRole('button', { name: /Manage invitations/ }).click();
  await admin.goto(`${ADMIN}/onboarding`);
  await openManagement();
  const region = name => admin.getByRole('region', { name });
  await region('Pharmacy rules').getByText('Pharmacy: papers not decided yet.').waitFor();
  assert.equal(await region('Pharmacy rules').getByRole('button', { name: 'No papers first' }).count(), 0);
  assert.match(await region('Pharmacy rules').innerText(), /missing or not the same as Food’s in .*nabq/);
  const card = name => admin.getByRole('listitem').filter({ has: admin.getByRole('button', { name: 'Approve and publish closed' }) }).filter({ hasText: name });
  for (const { name } of Object.values(shops)) {
    assert.match(await card(name).innerText(), /your decision on which papers/);
    assert.equal(await card(name).getByRole('button', { name: 'Approve and publish closed' }).isDisabled(), true);
  }
  await shot(admin, 'admin-onboarding-undecided');
  if (OUT) await region('Pharmacy rules').screenshot({ path: `${OUT}/admin-pharmacy-papers.png` });
  assert.deepEqual([await region('Pharmacy rules').getByLabel('Pharmacy licence').isChecked(), await region('Pharmacy rules').getByLabel('Pharmacy licence').isDisabled()], [true, true], 'the licence is always asked for');
  await region('Pharmacy rules').getByLabel('Pharmacist’s licence').check();
  answer(admin);
  await region('Pharmacy rules').getByRole('button', { name: 'Ask for these first' }).click();
  await admin.getByText('Pharmacy: papers first: Pharmacist’s licence, Pharmacy licence.').waitFor();
  answer(admin);
  await region('Grocery rules').getByRole('button', { name: 'No papers first' }).click();
  await admin.getByText('Grocery: no papers first.').waitFor();
  step('admin: papers undecided block both shops; the choice is recorded per service, and a pharmacy can’t go without');

  // The owner's page ----------------------------------------------------------------
  const { pharmacy } = shops;
  const password = randomBytes(18).toString('base64url');
  sql(`update auth.users set encrypted_password=extensions.crypt('${password}',extensions.gen_salt('bf')) where id='${pharmacy.profile}'`);
  const owner = await open({ viewport: { width: 390, height: 844 }, locale: 'en-GB' });
  await owner.goto(`${OWNER}/login`);
  const english = owner.getByRole('button', { name: 'English', exact: true });
  if (await english.count()) await english.first().click();
  await owner.getByLabel('Email').fill(pharmacy.email);
  await owner.getByLabel('Password', { exact: true }).fill(password);
  await owner.getByRole('button', { name: 'Sign in', exact: true }).click();
  await owner.getByText(/Personal care and hygiene only, no medicine/).waitFor();
  await owner.getByText('Business documents (0/2 approved)').waitFor();
  assert.equal(await owner.getByText(/Food licence/).count(), 0);
  await shot(owner, 'owner-application');
  const photo = await owner.screenshot({ type: 'jpeg' });
  for (const paper of [/Pharmacy licence/, /Responsible pharmacist/]) {
    const line = owner.getByRole('listitem').filter({ hasText: paper }).filter({ has: owner.locator('input[type=file]') }).last();
    await line.locator('input[type=file]').setInputFiles({ name: 'paper.jpg', mimeType: 'image/jpeg', buffer: photo });
    await owner.getByRole('listitem').filter({ hasText: paper }).filter({ hasText: /under review/ }).last().waitFor();
  }
  step('owner: signs in, sees only the two chosen papers and the no-medicine rule, and sends both photos');

  await admin.goto(`${ADMIN}/kyc?restaurant=${pharmacy.id}`);
  const applicant = admin.getByRole('article').filter({ hasText: pharmacy.name });
  for (let left = 2; left > 0; left--) {
    const approve = applicant.getByRole('button', { name: 'Approve', exact: true }).first();
    await approve.waitFor();
    if (left === 2) { assert.match(await applicant.innerText(), /Pharmacy licence/); await shot(admin, 'admin-papers'); }
    await admin.waitForFunction(() => [...document.querySelectorAll('article button')].some(b => b.textContent === 'Approve' && !b.disabled));
    await applicant.getByRole('button', { name: 'Approve', exact: true, disabled: false }).first().click();
    const want = String(3 - left);
    for (let n = 0; n < 50 && sql(`select count(*) from public.kyc_documents where subject_id='${pharmacy.id}' and status='approved'`) !== want; n++) await new Promise(done => setTimeout(done, 100));
    assert.equal(sql(`select count(*) from public.kyc_documents where subject_id='${pharmacy.id}' and status='approved'`), want);
  }
  step('admin: both licence photos open and are approved on the papers page');

  // Products, sign-off and the checklist -----------------------------------------------
  const token = (await call(anon, '/auth/v1/token?grant_type=password', { email: pharmacy.email, password })).access_token;
  await rpc({ token }, 'accept_partner_terms', { p_restaurant_id: pharmacy.id, p_terms_version: '2026-12-30-merchant-v2' });
  await rpc({ token }, 'submit_partner_payout', { p_restaurant_id: pharmacy.id, p_holder: 'Made-up Owner', p_wallet: '01000000000' });
  await rpc({ token }, 'set_restaurant_location', { p_restaurant_id: pharmacy.id, p_lat: 27.9107, p_lng: 34.3305 });
  const section = sql(`insert into public.menu_sections(restaurant_id,name) values('${pharmacy.id}','Shelf') returning id`);
  sql(`insert into public.menu_items(restaurant_id,section_id,name,description,price_egp,requires_prescription) values
    ('${pharmacy.id}','${section}','Made-up tablets','',90,true),('${pharmacy.id}','${section}','Sun cream','Factor 50',60,false)`);
  await owner.goto(`${OWNER}/menu?brand=${pharmacy.id}`);
  const stock = owner.locator('details').filter({ has: owner.getByLabel(/Dish stock · Sun cream/) });
  await stock.locator('summary').click();
  await stock.getByRole('button', { name: 'Mark available now' }).click();
  await stock.getByText(/Our team reviews this product before it can go on sale/).waitFor();
  await shot(owner, 'owner-product-waits');
  step('owner: a product nobody reviewed stays off sale, and the page says why');

  await admin.goto(`${ADMIN}/onboarding`);
  await openManagement();
  const shop = admin.locator('details').filter({ hasText: `${pharmacy.name}: launch checklist, sign-off and products` });
  await shop.locator('summary').click();
  await shop.getByText('To do: shop alerts, 0 of 1 shop logins get new orders on a phone').waitFor();
  await shop.getByText('Ready: pickup, the pin is inside the service area').waitFor();
  await shop.getByText(/^To do: delivery fees, missing or not the same as Food’s in/).waitFor();
  await shop.getByText(/^Ready: dispatch, a person offers orders to riders in 11 of 11 areas/).waitFor();
  await shop.getByText('Needs a prescription, so it is never sold.').waitFor();
  assert.equal(await shop.getByLabel('Choose Made-up tablets').count(), 0);
  assert.equal(await shop.getByRole('button', { name: 'Food and drink' }).count(), 0, 'a pharmacy sells no food');
  answer(admin, 'Folder 1, checked in person');
  await shop.getByRole('button', { name: 'Sign off papers' }).click();
  await shop.getByText('Its papers are signed off.').waitFor();
  await shop.getByLabel('Choose Sun cream').check();
  await shop.getByRole('button', { name: 'Personal care', exact: true }).click();
  await shop.getByText('Reviewed as personal care, not on sale until the owner marks it available.').waitFor();
  if (OUT) await shop.screenshot({ path: `${OUT}/admin-pharmacy-checklist.png` });
  await owner.reload();
  await owner.getByText('Reviewed and off sale: 1. Open each one you have in stock and choose Mark available now.').waitFor();
  await shot(owner, 'owner-put-back-on-sale');
  await stock.locator('summary').click();
  await stock.getByRole('button', { name: 'Mark available now' }).click();
  await stock.getByText(/Current stock verified/).waitFor();
  await owner.getByText(/Reviewed and off sale/).waitFor({ state: 'detached' });
  step('admin: reads the launch checklist, signs off the papers and reviews the product, and the owner can then sell it');

  // A grocery has the same review, for several products at once.
  const { grocery } = shops;
  const shelf = sql(`insert into public.menu_sections(restaurant_id,name) values('${grocery.id}','Shelf') returning id`);
  sql(`insert into public.menu_items(restaurant_id,section_id,name,price_egp) select '${grocery.id}','${shelf}',n,60 from unnest(array['Rice','Tea','Unknown tablets']) n`);
  await admin.reload();
  await openManagement();
  const store = admin.locator('details').filter({ hasText: `${grocery.name}: launch checklist and products` });
  await store.locator('summary').click();
  await store.getByText(/Never medicine, alcohol, tobacco or vapes/).waitFor();
  assert.equal(await store.getByRole('button', { name: 'Food and drink' }).isDisabled(), true);
  for (const name of ['Rice', 'Tea']) await store.getByLabel(`Choose ${name}`).check();
  if (OUT) await store.screenshot({ path: `${OUT}/admin-grocery-products.png` });
  // The owner changes one of them while the admin is reading.
  sql(`update public.menu_items set name='Tea with something else' where restaurant_id='${grocery.id}' and name='Tea'`);
  await store.getByRole('button', { name: 'Food and drink' }).click();
  await admin.getByText(/A product was changed just now, so nothing was saved/).waitFor();
  await store.getByLabel('Choose Tea with something else').waitFor();
  assert.equal(sql(`select count(*) from public.menu_items i where restaurant_id='${grocery.id}' and private.product_reviewed(i.id)`), '0');
  await store.getByLabel('Choose Rice').check();
  await store.getByRole('button', { name: 'Food and drink' }).click();
  await store.getByText('Reviewed as food and drink, not on sale until the owner marks it available.').waitFor();
  assert.equal(sql(`select string_agg(name,',') from public.menu_items i where restaurant_id='${grocery.id}' and private.product_reviewed(i.id)`), 'Rice');
  step('admin: a grocery’s products are ticked and reviewed together, and one changed in the meantime saves nothing');

  await admin.reload();
  assert.match(await card(pharmacy.name).innerText(), /delivery fees that match Food’s for/);
  assert.equal(await card(pharmacy.name).getByRole('button', { name: 'Approve and publish closed' }).isDisabled(), true);
  sql(`insert into public.delivery_fee_rules(zone_id,vertical_id,base_fee,min_fee) select zone_id,'pharmacy',base_fee,min_fee from public.delivery_fee_rules where vertical_id='food'`);
  await admin.reload();
  await openManagement();
  answer(admin);
  await card(pharmacy.name).getByRole('button', { name: 'Approve and publish closed' }).click();
  await admin.getByText(/Pharmacy: papers first/).waitFor();
  for (let n = 0; n < 50 && sql(`select onboarding_status from public.restaurants where id='${pharmacy.id}'`) !== 'approved'; n++) await new Promise(done => setTimeout(done, 100));
  assert.equal(sql(`select onboarding_status||' '||is_active||' '||is_open from public.restaurants where id='${pharmacy.id}'`), 'approved true false');
  const seen = await fetch(`${API}/rest/v1/restaurants?id=eq.${pharmacy.id}&select=id`, { headers: { apikey: anon } }).then(reply => reply.json());
  assert.deepEqual(seen, []);
  step('admin: no approval without delivery fees; with Food’s the pharmacy is approved closed, and the public still sees nothing');

  await admin.reload();
  await openManagement();
  await shop.locator('summary').click();
  answer(admin, 'Made-up licence ran out');
  await shop.getByRole('button', { name: 'Take back sign-off' }).click();
  await shop.getByText('Its papers are not signed off yet, so it can’t open.').waitFor();
  assert.equal(sql(`select onboarding_status||' '||is_active from public.restaurants where id='${pharmacy.id}'`), 'submitted false');
  await owner.goto(`${OWNER}/onboarding`);
  const arabic = owner.getByRole('button', { name: 'العربية', exact: true });
  if (await arabic.count()) { await arabic.first().click(); await owner.getByText(/بدون أدوية/).waitFor(); await shot(owner, 'owner-application-arabic'); }
  step('admin: taking the sign-off back hides it; the owner’s page also reads in Arabic without sideways scrolling');

  assert.deepEqual(errors, [], 'no script errors');
  // The owner's map asks for its pictures; the request is stopped here.
  assert.deepEqual([...new Set(outside)].filter(host => host !== 'tile.openstreetmap.org'), [], 'nothing asked for another address');
  assert.equal(sql(`select string_agg(id||launch_stage||is_active,',' order by id) from public.verticals`), stages);
  step('no script error, no request outside the stack, no launch stage changed');
} catch (error) {
  for (const [n, page] of browser.contexts().flatMap(context => context.pages()).entries()) if (OUT) await page.screenshot({ path: `${OUT}/failed-${n}.png`, fullPage: true });
  throw error;
} finally {
  await browser.close();
  sql(`delete from private.platform_owners where user_id='${boss.id}'; update public.restaurants set is_active=false where vertical_id in ('grocery','pharmacy') and is_active;
    delete from public.delivery_fee_rules where vertical_id in ('grocery','pharmacy'); delete from private.service_paper_decisions`);
}
console.log(`PASS ${checks} grocery and pharmacy checks on the real pages`);
