// A restaurant's menu from the phone to dishes, against the disposable local
// Supabase stack: real sign-ins, real Storage with its policies, the real
// menu-files function and both dashboards as they ship. Every account,
// restaurant and file here is made up.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { signedDashboardAdmin } from './operator-support-browser.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const shots = process.env.MENU_SCREENS;
if (shots) mkdirSync(shots, { recursive: true });
const API = 'http://127.0.0.1:54321';
const BUCKET = 'menu-files';
const STEP = 6 * 1024 * 1024;

// The output holds keys. It stays in this process.
const status = execFileSync('supabase', ['status', '-o', 'env', '--workdir', process.env.STACK_DIR], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const fields = Object.fromEntries([...status.matchAll(/^(\w+)="([^"]*)"$/gm)].map(match => [match[1], match[2]]));
assert.equal(new URL(fields.API_URL).origin, API, 'only the disposable stack');
const anon = fields.ANON_KEY, service = fields.SERVICE_ROLE_KEY;
const sql = query => execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query], { encoding: 'utf8' }).trim();
const step = text => console.log(`ok  ${text}`);

async function call(token, path, body, { method = 'POST', headers = {}, raw = false } = {}) {
  const response = await fetch(API + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { apikey: token === service ? service : anon, authorization: `Bearer ${token}`, ...(raw || body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* Not every answer is JSON. */ }
  return { status: response.status, ok: response.ok, data, headers: response.headers };
}
async function must(promise, what) {
  const answer = await promise;
  assert.ok(answer.ok, `${what}: HTTP ${answer.status} ${answer.data?.message ?? answer.data?.error ?? ''}`);
  return answer.data;
}
const rpc = (token, name, args) => call(token, `/rest/v1/rpc/${name}`, args);

async function account(label) {
  const email = `${label}-${randomUUID()}@example.test`, password = randomBytes(18).toString('base64url');
  const user = await must(call(service, '/auth/v1/admin/users', { email, password, email_confirm: true }), `create ${label}`);
  return { id: user.id, email, password, ...(await signIn({ email, password })) };
}
async function signIn({ email, password }) {
  const session = await must(call(anon, '/auth/v1/token?grant_type=password', { email, password }), 'sign in');
  return { token: session.access_token, session };
}

const encoded = value => Buffer.from(value).toString('base64');
const begin = (token, path, type, size) => call(token, '/storage/v1/upload/resumable', undefined, { headers: {
  'tus-resumable': '1.0.0', 'x-upsert': 'false', 'upload-length': String(size),
  'upload-metadata': `bucketName ${encoded(BUCKET)},objectName ${encoded(path)},contentType ${encoded(type)}`,
} });
const patch = (token, at, offset, bytes) => call(token, new URL(at, API).pathname, bytes, { method: 'PATCH', raw: true, headers: {
  'tus-resumable': '1.0.0', 'upload-offset': String(offset), 'content-type': 'application/offset+octet-stream' } });
async function send(token, path, type, bytes) {
  const started = await begin(token, path, type, bytes.length);
  if (!started.ok) return started;
  let last = started;
  for (let at = 0; at < bytes.length && last.ok; at += STEP) last = await patch(token, started.headers.get('location'), at, bytes.subarray(at, at + STEP));
  return last;
}
const record = (token, path, name) => call(token, '/functions/v1/menu-files', { action: 'add', path, name });
const remove = (token, id) => call(token, '/functions/v1/menu-files', { action: 'remove', id });
const open = (token, path) => call(token, `/storage/v1/object/authenticated/${BUCKET}/${path}`, undefined, { method: 'GET' });
const stored = path => sql(`select count(*) from storage.objects where bucket_id='${BUCKET}' and name='${path}'`) === '1';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('a made-up menu page')]);
const pdf = size => Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(size)]);
const file = (user, target, ext) => `${user.id}/${target}/${randomUUID()}.${ext}`;

const owner = await account('owner'), rival = await account('rival'), guest = await account('guest'), admin = await account('admin');
sql(`update public.users set role='admin' where id='${admin.id}'`);
const zone = sql("select id from public.zones where is_active order by id limit 1");
const apply = (user, name) => must(rpc(user.token, 'apply_as_restaurant', {
  p_name: name, p_description: '', p_cuisines: [], p_phone: '01000000000', p_address: 'Behind the made-up market', p_zone: zone, p_lat: null, p_lng: null,
  p_is_open_24h: false, p_prep_low: 20, p_prep_high: 30, p_payout_method: '', p_payout_bank_name: '', p_payout_iban: '', p_payout_wallet: '', p_payout_holder: '',
  p_terms_version: '2026-12-31-merchant-v3' }), `apply as ${name}`);

// --- Before the application --------------------------------------------------
const photo = file(owner, 'new', 'jpg');
await must(send(owner.token, photo, 'image/jpeg', JPEG), 'send a photo before applying');
const first = await must(record(owner.token, photo, 'page 1.jpg'), 'record it');
assert.equal((await must(record(owner.token, photo, 'page 1.jpg'), 'record it twice')).id, first.id);
assert.equal((await begin(owner.token, photo, 'image/jpeg', JPEG.length)).status, 409, 'the page takes this answer as already sent');
step('a photo is kept once, however often it is sent');

const big = pdf(9 * 1024 * 1024), bigPath = file(owner, 'new', 'pdf');
const started = await begin(owner.token, bigPath, 'application/pdf', big.length);
assert.equal(started.status, 201);
const at = started.headers.get('location');
assert.ok((await patch(owner.token, at, 0, big.subarray(0, STEP))).ok);
const asked = await call(owner.token, new URL(at, API).pathname, undefined, { method: 'HEAD', headers: { 'tus-resumable': '1.0.0' } });
assert.equal(Number(asked.headers.get('upload-offset')), STEP, 'the server remembers how much arrived');
assert.ok((await patch(owner.token, at, STEP, big.subarray(STEP))).ok);
await must(record(owner.token, bigPath, 'menu.pdf'), 'record the PDF');
step('a 9 MB PDF goes on after a break without starting again');

// --- What is refused ---------------------------------------------------------
const fake = file(owner, 'new', 'pdf');
await must(send(owner.token, fake, 'application/pdf', Buffer.from('MZ this is a program')), 'send a fake PDF');
const refused = await record(owner.token, fake, 'menu.pdf');
assert.deepEqual([refused.status, refused.data.error], [422, 'unsupported_file']);
assert.equal(stored(fake), false, 'the fake file is deleted');
assert.ok(!(await begin(owner.token, file(owner, 'new', 'jpg'), 'text/html', 10)).ok, 'a web page');
assert.ok(!(await begin(owner.token, file(owner, 'new', 'pdf'), 'application/pdf', 20 * 1024 * 1024 + 1)).ok, 'over 20 MB');
assert.ok(!(await send(rival.token, file(owner, 'new', 'jpg'), 'image/jpeg', JPEG)).ok, 'into someone else’s folder');
assert.ok(!(await send(anon, file(owner, 'new', 'jpg'), 'image/jpeg', JPEG)).ok, 'without signing in');
assert.ok(!(await record(rival.token, photo, 'mine.jpg')).ok, 'claiming someone else’s file');
assert.ok(!(await call(owner.token, `/storage/v1/object/${BUCKET}/${photo}`, undefined, { method: 'DELETE' })).ok || stored(photo), 'no deleting around the record');
for (const [who, token] of [['another owner', rival.token], ['a visitor', anon]]) assert.ok(!(await open(token, photo)).ok, `${who} opened the file`);
assert.ok(!(await call(anon, `/storage/v1/object/public/${BUCKET}/${photo}`, undefined, { method: 'GET' })).ok, 'no public address');
assert.ok((await open(owner.token, photo)).ok, 'the sender opens their own');
step('wrong types, big files, other people’s files and visitors are refused');

// --- Applying ----------------------------------------------------------------
const kitchen = await apply(owner, 'Made-up Grill');
const other = await apply(rival, 'Made-up Rival');
const mine = await must(rpc(owner.token, 'my_menu_files', { p_restaurant_id: kitchen }), 'list after applying');
assert.deepEqual(mine.map(entry => [entry.kind, entry.used]), [['photo', false], ['pdf', false]]);
assert.ok(!(await rpc(rival.token, 'my_menu_files', { p_restaurant_id: kitchen })).ok);
assert.ok(!(await send(rival.token, file(rival, kitchen, 'jpg'), 'image/jpeg', JPEG)).ok, 'a rival adds to this menu');
assert.ok(!(await open(rival.token, photo)).ok);
assert.ok((await remove(rival.token, first.id)).data.removed && stored(photo), 'a rival’s remove changes nothing');
await must(send(owner.token, file(owner, kitchen, 'jpg'), 'image/jpeg', JPEG), 'send one after applying');
step('files sent before the application belong to the new restaurant');

// --- The dashboards ----------------------------------------------------------
async function dashboard(surface, port) {
  const cwd = join(root, 'apps', surface);
  const build = spawn('npm', ['run', 'build:export'], { cwd, stdio: 'inherit', env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
    SENTRY_AUTH_TOKEN: '', NEXT_PUBLIC_SENTRY_DSN: '', NEXT_PUBLIC_SUPABASE_URL: API, NEXT_PUBLIC_SUPABASE_ANON_KEY: anon } });
  assert.equal((await once(build, 'exit'))[0], 0, `${surface} build`);
  // The page rules the live site sends, so that nothing passes here that a real browser would refuse there.
  const rules = [...readFileSync(join(cwd, 'public/.htaccess'), 'utf8').matchAll(/Content-Security-Policy "([^"]+)"/g)].map(match => match[1]
    .replace('; upgrade-insecure-requests', '').replace("connect-src 'self'", `connect-src 'self' ${API} ${API.replace('http', 'ws')}`).replace("img-src 'self'", `img-src 'self' ${API}`));
  assert.equal(rules.length, 2, 'one rule for the pages and one for the menu reader');
  assert.ok(!rules[0].includes('wasm') && rules[1].includes("'wasm-unsafe-eval'"));
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.gz': 'application/gzip', '.txt': 'text/plain' };
  const server = createServer((request, response) => {
    let path = join(cwd, 'out', normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)));
    let found = statSync(path, { throwIfNoEntry: false });
    if (found?.isDirectory()) found = statSync(path = join(path, 'index.html'), { throwIfNoEntry: false });
    response.setHeader('content-security-policy', /\/menu-engine\.[0-9a-f]+\.js$/.test(path) ? rules[1] : rules[0]);
    if (!found) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(readFileSync(path));
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { origin: `http://127.0.0.1:${port}`, stop: () => { server.close(); server.closeAllConnections(); } };
}
async function visit(browser, origin, session, device) {
  const context = await browser.newContext({ ...device, serviceWorkers: 'block' });
  context.setDefaultTimeout(60_000);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return [origin, API].includes(url.origin) || ['data:', 'blob:'].includes(url.protocol) ? route.fallback() : route.abort();
  });
  await context.addInitScript(({ session, origin }) => {
    if (location.origin !== origin) return;
    if (!localStorage.getItem('sb-127-auth-token')) localStorage.setItem('sb-127-auth-token', JSON.stringify(session));
    localStorage.setItem('sharmeats.merchant.language', 'en');
  }, { session, origin });
  const page = await context.newPage();
  page.on('dialog', dialog => void dialog.accept());
  return page;
}
const picture = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true }); };
const drawn = async (page, words) => Buffer.from(await page.evaluate(words => {
  const canvas = document.createElement('canvas');
  canvas.width = 3400; canvas.height = 2400;
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fff'; pen.fillRect(0, 0, 3400, 2400);
  // Grain, as a camera adds, so that the file is as heavy as a real photo.
  const grain = pen.createImageData(1400, 1400);
  for (let i = 0; i < grain.data.length; i += 65536) crypto.getRandomValues(grain.data.subarray(i, i + 65536));
  pen.putImageData(grain, 2000, 1000);
  pen.fillStyle = '#111'; pen.font = '160px sans-serif';
  words.forEach((line, i) => pen.fillText(line, 120, 260 + i * 240));
  return canvas.toDataURL('image/png').split(',')[1];
}, words), 'base64');

const sites = [];
const browser = await chromium.launch();
try {
  const merchant = await dashboard('merchant-web', 4401); sites.push(merchant);
  const phone = await visit(browser, merchant.origin, (await signIn(owner)).session, devices['Pixel 7']);
  await phone.goto(`${merchant.origin}/`);
  // The one sent a moment ago was never recorded: opening the page finishes it.
  await phone.getByText('3 received', { exact: true }).waitFor();
  const pages = [await drawn(phone, ['Grills', 'Kofta 120', 'Shish tawook 140']), await drawn(phone, ['Drinks', 'Tea 10'])];
  let drops = 0;
  await phone.route('**/storage/v1/upload/resumable/**', route => (route.request().method() === 'PATCH' && drops++ === 0 ? route.abort('connectionreset') : route.fallback()));
  await phone.getByLabel('Choose photos or a PDF', { exact: true }).setInputFiles([
    { name: 'IMG_1.png', mimeType: 'image/png', buffer: pages[0] }, { name: 'IMG_2.png', mimeType: 'image/png', buffer: pages[1] },
    { name: 'drinks.pdf', mimeType: 'application/pdf', buffer: pdf(7 * 1024 * 1024) }]);
  await phone.getByText(/No connection/).waitFor();
  await phone.getByText('6 received', { exact: true }).waitFor();
  assert.equal(await phone.getByRole('button', { name: /dishes from these files/ }).count(), 0, 'reading is off until the team switches it on');
  await picture(phone, 'owner-files');
  await phone.getByRole('button', { name: 'Remove PDF 1', exact: true }).click();
  await phone.getByText('5 received', { exact: true }).waitFor();
  assert.equal(stored(bigPath), false, 'a removed file is gone from storage too');
  const sizes = sql(`select string_agg(bytes::text, ',' order by created_at desc) from private.menu_files where restaurant_id='${kitchen}' and kind='photo' and file_name like 'IMG_%'`).split(',').map(Number);
  assert.ok(sizes.length === 2 && sizes.every(size => size < 4 * 1024 * 1024), `photos went out smaller: ${sizes} from ${pages.map(page => page.length)}`);
  step(`two big photos and a PDF arrive from a phone over a dropped line (${sizes.map(size => Math.round(size / 1024)).join(' and ')} KB instead of ${pages.map(page => Math.round(page.length / 1024)).join(' and ')})`);

  // --- The team ---------------------------------------------------------------
  const single = (await signIn(admin)).token;
  await must(rpc(single, 'admin_menu_files', {}), 'an admin without a second step yet');
  const verified = await signedDashboardAdmin({ url: API, anonKey: anon, users: { support_admin: admin } });
  assert.ok(!(await open((await signIn(admin)).token, photo)).ok, 'a password alone no longer opens files once the admin has an authenticator');
  assert.ok((await open(verified.session.access_token, photo)).ok);
  for (const token of [owner.token, guest.token, anon]) assert.ok(!(await rpc(token, 'admin_menu_files', {})).ok);
  assert.ok(!(await rpc(owner.token, 'admin_mark_menu_files', { p_ids: [first.id], p_used: true })).ok);

  const team = await dashboard('admin-web', 4402); sites.push(team);
  const desk = await visit(browser, team.origin, verified.session, { viewport: { width: 1280, height: 900 } });
  await desk.goto(`${team.origin}/menu-files/`);
  await desk.getByRole('button', { name: /Made-up Grill/ }).click();
  // The first two are a few made-up bytes. The third is a real picture from the phone.
  await desk.getByRole('group', { name: 'Files' }).getByRole('button', { name: '3', exact: true }).click();
  await desk.locator('img[alt="Menu file 3"]').waitFor();
  await desk.waitForFunction(() => document.querySelector('img[alt="Menu file 3"]')?.naturalWidth > 2000);
  const dishes = () => sql(`select count(*) from public.menu_items where restaurant_id='${kitchen}'`);
  await desk.getByLabel(/One dish per line/).fill('Grills:\nKofta 120\nShish tawook 140\nDrinks:\nTea 10');
  const add = desk.getByRole('button', { name: 'Add 3 dishes', exact: true });
  assert.equal(await add.isDisabled(), true, 'prices come first');
  assert.equal(dishes(), '0');
  await desk.getByLabel(/cover all 5 files/).check();
  await desk.getByLabel('I compared every price with the menu', { exact: true }).check();
  await picture(desk, 'admin-dishes');
  await add.click();
  await desk.getByText(/dishes made/).first().waitFor();
  assert.equal(dishes(), '3');
  assert.equal(sql(`select string_agg(price_egp::text, ',' order by price_egp) from public.menu_items where restaurant_id='${kitchen}'`), '10,120,140');
  assert.equal(sql(`select is_active from public.restaurants where id='${kitchen}'`), 'f');
  assert.deepEqual(await must(call(guest.token, `/rest/v1/menu_items?restaurant_id=eq.${kitchen}&select=id`, undefined, { method: 'GET' }), 'a customer looks'), [], 'customers see nothing before approval');
  assert.equal(sql(`select count(*) from public.menu_items where restaurant_id='${other}'`), '0');
  const kept = await remove(owner.token, first.id);
  assert.deepEqual([kept.status, kept.data.error], [409, 'already_used']);
  step('dishes are added only after the prices were compared, and customers see none before approval');

  // The counter: the team photographs the menu for a restaurant that has none yet.
  const counter = file(admin, other, 'jpg');
  await must(send(verified.session.access_token, counter, 'image/jpeg', JPEG), 'the team sends a photo');
  await must(record(verified.session.access_token, counter, 'counter.jpg'), 'and records it');
  assert.equal((await must(rpc(rival.token, 'my_menu_files', { p_restaurant_id: other }), 'the owner looks')).length, 1);
  assert.ok((await open(rival.token, counter)).ok, 'the owner sees what the team sent for them');
  step('a photo taken at the counter belongs to that restaurant');

  // --- Reading by itself --------------------------------------------------------
  const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  const truth = JSON.parse(fixture('menu-truth.json'));
  const right = Object.values(truth).flat();
  sql("update public.platform_settings set value='true' where key='menu_reading'");
  const cook = await account('cook');
  const koshary = await apply(cook, 'Made-up Koshary');
  const sent = [];
  for (const [name, type, ext] of [['menu-arabic-photo.jpg', 'image/jpeg', 'jpg'], ['menu-sizes.pdf', 'application/pdf', 'pdf']]) {
    const path = file(cook, koshary, ext);
    await must(send(cook.token, path, type, fixture(name)), `send ${name}`);
    sent.push((await must(record(cook.token, path, name), `record ${name}`)).id);
  }
  const reader = await visit(browser, merchant.origin, (await signIn(cook)).session, devices['Pixel 7']);
  const refusedByPage = [];
  reader.on('console', message => { if (/Content.Security.Policy/i.test(message.text())) refusedByPage.push(message.text()); });
  const began = Date.now();
  await reader.goto(`${merchant.origin}/`);
  await reader.getByText(/^We found \d+ dishes$/).waitFor({ timeout: 300_000 });
  await reader.getByText(/^Reading file/).waitFor({ state: 'detached', timeout: 300_000 });
  const took = Math.round((Date.now() - began) / 1000);
  assert.deepEqual(refusedByPage, []);
  const items = () => sql(`select count(*) from public.menu_items where restaurant_id='${koshary}'`);
  assert.equal(items(), '0', 'nothing is on the menu before the owner confirms');
  assert.equal(sql(`select count(*) from private.menu_files where restaurant_id='${koshary}' and used_at is not null`), '0');
  // The list outlives a closed page.
  await reader.reload();
  await reader.getByText(`We found ${right.length} dishes`, { exact: true }).waitFor();
  const rows = reader.locator('fieldset > div');
  assert.equal(await rows.count(), right.length);
  await picture(reader, 'owner-dishes');
  let good = 0, all = 0, asked2 = 0;
  for (const [i, dish] of right.entries()) {
    const row = rows.nth(i), marked = await row.getAttribute('data-problem');
    if (marked) asked2 += 1;
    const prices = row.locator('input[inputmode=numeric]');
    assert.equal(await prices.count(), dish.prices.length, `prices of dish ${i + 1}`);
    for (const [j, [, price]] of dish.prices.entries()) {
      all += 1;
      if (await prices.nth(j).inputValue() === String(price)) good += 1;
      else assert.ok(marked, `a wrong price of dish ${i + 1} is marked`);
    }
  }
  assert.ok(good >= all * 0.9, `${good} of ${all} prices right`);
  const agree = reader.getByLabel('I compared every price with my menu', { exact: true });
  // What an owner does: correct what is wrong, say yes to what is right.
  for (const [i, dish] of right.entries()) {
    const row = rows.nth(i), name = row.getByLabel('Dish name', { exact: true });
    if (await name.inputValue() !== dish.name) await name.fill(dish.name);
    for (const [j, [, price]] of dish.prices.entries()) {
      const field = row.locator('input[inputmode=numeric]').nth(j);
      if (await field.inputValue() !== String(price)) await field.fill(String(price));
    }
    if (await row.getAttribute('data-problem')) await row.getByRole('button', { name: /is right$/ }).click();
  }
  await agree.check();
  // The answer to the first try is lost on the way back. The second must not double the menu.
  let lost = 0, original, submitted;
  const confirmUrl = '**/rest/v1/rpc/confirm_read_menu';
  await reader.route(confirmUrl, async route => {
    if (route.request().method() !== 'POST' || lost++ > 0) return route.fallback();
    submitted = route.request().postDataJSON();
    original = await route.fetch();
    await route.abort('connectionreset');
  });
  const confirmedCount = async response => {
    const result = await response.json();
    assert.ok(response.ok(), `menu confirmation HTTP ${response.status()} ${result?.code ?? ''} ${result?.message ?? ''}`);
    assert.equal(result, right.length);
    assert.equal(items(), String(right.length), 'all dishes saved exactly once');
  };
  const yes = reader.getByRole('button', { name: `Confirm ${right.length} dishes`, exact: true });
  await yes.click();
  await reader.getByText(/Your list is still here/).waitFor();
  await confirmedCount(original);
  assert.equal(await rows.first().locator('input[inputmode=numeric]').first().isDisabled(), true, 'cannot change a price before the outcome is known');
  // The server now considers the source files used. Resolve the original request even after a reload.
  await reader.reload();
  const retry = reader.getByRole('button', { name: 'Retry confirmation', exact: true });
  await retry.waitFor();
  assert.equal(await rows.first().locator('input[inputmode=numeric]').first().isDisabled(), true);
  const retried = reader.waitForResponse(response => response.url().endsWith('/rpc/confirm_read_menu') && response.request().method() === 'POST');
  await retry.click();
  const receipt = await retried;
  assert.deepEqual(receipt.request().postDataJSON(), submitted, 'same request, files and prices on retry');
  await confirmedCount(receipt);
  await reader.getByText(`Confirmed. ${right.length} dishes are on your menu.`, { exact: true }).waitFor();
  await picture(reader, 'owner-confirmed');
  assert.ok(lost >= 2);
  const menu = JSON.parse(sql(`select json_agg(json_build_object('section', s.name, 'name', i.name, 'prices', coalesce((select json_agg(json_build_array(o.name, i.price_egp + o.price_delta_egp) order by o.price_delta_egp)
    from public.modifiers m join public.modifier_options o on o.modifier_id=m.id where m.item_id=i.id), json_build_array(json_build_array('', i.price_egp)))))
    from public.menu_items i join public.menu_sections s on s.id=i.section_id where i.restaurant_id='${koshary}'`));
  const plain = list => list.map(dish => `${dish.name}: ${dish.prices.map(price => price.join(' ')).join(', ')}`).sort();
  assert.deepEqual(plain(menu), plain(right));
  assert.equal(sql(`select count(*) from private.menu_files where restaurant_id='${koshary}' and used_at is not null`), '2');
  assert.deepEqual(await must(call(guest.token, `/rest/v1/menu_items?restaurant_id=eq.${koshary}&select=id`, undefined, { method: 'GET' }), 'a customer looks'), []);
  assert.ok(!(await rpc(rival.token, 'confirm_read_menu', { p_request: randomUUID(), p_restaurant_id: koshary, p_file_ids: sent, p_dishes: [{ section: 'x', name: 'y', description: '', price: 1, sizes: [] }] })).ok, 'a rival confirms');
  step(`an Arabic photo and a PDF with sizes became ${right.length} dishes in ${took} s on the phone page: ${good} of ${all} prices right, ${asked2} dishes marked, saved once after a lost answer`);

  const list = file(rival, other, 'pdf');
  await must(send(rival.token, list, 'application/pdf', fixture('menu-sizes.pdf')), 'the rival sends a PDF');
  await must(record(rival.token, list, 'menu.pdf'), 'and it is recorded');
  await desk.goto(`${team.origin}/menu-files/`);
  await desk.getByRole('button', { name: /Made-up Rival/ }).click();
  await desk.getByRole('group', { name: 'Files' }).getByRole('button', { name: '2 PDF', exact: true }).click();
  await desk.getByRole('button', { name: 'Read this file', exact: true }).click();
  await desk.waitForFunction(() => document.querySelector('#dish-draft')?.value.includes('Margherita (S) 120'), undefined, { timeout: 120_000 });
  await picture(desk, 'admin-read');
  assert.equal(sql(`select count(*) from public.menu_items where restaurant_id='${other}'`), '0');
  step('the team can read a file into the draft box, and nothing is saved by that');
} catch (error) {
  for (const [i, page] of browser.contexts().flatMap(context => context.pages()).entries()) await picture(page, `failed-${i}`).catch(() => undefined);
  throw error;
} finally {
  await browser.close();
  for (const site of sites) site.stop();
}
console.log('PASS menu upload on the real stack');
