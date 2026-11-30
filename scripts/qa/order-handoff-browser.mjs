// Browser acceptance on the actual Expo React Native Web routes. This consumes
// the synthetic logins and matching receipts from order-handoff.mjs. The only
// network hosts allowed are the test Metro server and the local Supabase API.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyKitchenDecision } from './order-decision-browser.mjs';
import { verifyOrderSupport } from './order-support-browser.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const loader = createRequire(import.meta.url);
const { chromium } = loader(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const fixture = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
const proof = JSON.parse(readFileSync(process.env.E2E_EVIDENCE_PATH, 'utf8'));
const api = new URL(fixture.url);
assert.ok(api.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(api.hostname) && api.port === '54321');
assert.deepEqual(proof.results.map(r => r.locale), ['ar', 'en']);
const output = resolve(process.env.E2E_BROWSER_ARTIFACTS ?? 'browser-artifacts');
mkdirSync(output, { recursive: true });
const menuId = 'e2e10000-0000-4000-8000-000000000002';
const roles = process.env.E2E_BROWSER_ROLE ? [process.env.E2E_BROWSER_ROLE] : ['customer', 'restaurant', 'driver'];
assert.ok(roles.every(role => ['customer', 'driver', 'restaurant'].includes(role)));
const completed = [];
const responseTimes = [];
function recordVisibleOrder(role, locale, start, metric = 'navigation_to_visible_order_ms') {
  responseTimes.push({ role, locale, metric, ms: Math.round(performance.now() - start) });
}
const browserOrders = new Map();
const browserOrderCodes = new Map();
const failures = [];

function recordFailure(role, locale, error) {
  let detail = String(error.message).split('\n').slice(0, 8).join('\n');
  for (const user of Object.values(fixture.users)) {
    detail = detail.replaceAll(user.email, '[fixture login]').replaceAll(user.password, '[redacted]');
  }
  failures.push({ role, customerLocale: locale });
  console.error('FAIL browser', role, locale, detail);
}

function saveProgress() {
  writeFileSync(resolve(output, 'browser-evidence.json'), JSON.stringify({
    scope: 'React Native Web / Chromium / loopback Supabase', completed, failures, responseTimes,
    timingScope: { server: 'Expo Metro development', backend: 'loopback Supabase', viewport: { width: 390, height: 844 } },
    checkoutOrders: Array.from(browserOrders, ([customerLocale, browserCheckoutOrderId]) => ({ customerLocale, browserCheckoutOrderId, shortCode: browserOrderCodes.get(customerLocale) })),
  }, null, 2) + '\n');
}

async function serve(role, port) {
  const child = spawn(process.execPath, ['--dns-result-order=ipv4first', 'node_modules/expo/bin/cli', 'start', '--localhost', '--port', String(port), '--max-workers', '2'], {
    cwd: resolve(root, 'apps', role), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, CI: '1', EXPO_OFFLINE: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', EXPO_PUBLIC_USE_SUPABASE: 'true',
      EXPO_PUBLIC_SUPABASE_URL: api.origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: fixture.anonKey, EXPO_PUBLIC_POSTHOG_API_KEY: '',
      EXPO_PUBLIC_SENTRY_DSN: '', SENTRY_DISABLE_AUTO_UPLOAD: 'true' },
  });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log = (log + data).slice(-20000); });
  const close = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch {} };
  const url = 'http://127.0.0.1:' + port;
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline && child.exitCode === null) {
    if (await fetch(url + '/status', { signal: AbortSignal.timeout(1200) }).then(r => r.text()).catch(() => '') === 'packager-status:running') {
      return { url, close, log: () => log };
    }
    await delay(500);
  }
  close();
  throw new Error(role + ' Metro did not start: ' + log.slice(-900));
}

async function openContext(browser, role, metro, user, locale) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    locale: locale === 'ar' ? 'ar-EG' : 'en-US', serviceWorkers: 'block', permissions: [] });
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    return [metro.url, api.origin].includes(url.origin) || ['data:', 'blob:'].includes(url.protocol)
      ? route.continue() : route.abort();
  });
  if (role === 'customer') {
    // The customer app uses phone OTP. Open an already authenticated fixture
    // session minted by GoTrue, exactly as a returning customer would have it.
    const response = await fetch(api.origin + '/auth/v1/token?grant_type=password', { method: 'POST', redirect: 'error',
      headers: { apikey: fixture.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: user.password }) });
    assert.equal(response.status, 200);
    const session = await response.json();
    assert.equal(session.user.id, user.id);
    await ctx.addInitScript(({ session, key, locale }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(session));
      if (!localStorage.getItem('@sharmeats:session:v1')) localStorage.setItem('@sharmeats:session:v1', JSON.stringify({
        isSignedIn: true, phone: '+201000000000', locale, currency: 'EGP', pushPrimerAsked: true, allergyNudgeDismissed: true,
        selectedAddressId: 'e2e10000-0000-4000-8000-00000000000' + (locale === 'ar' ? '6' : '7'),
      }));
    }, { session, key: 'sb-' + api.hostname.split('.')[0] + '-auth-token', locale });
  } else {
    // A returning kitchen/driver stores its language separately from the browser and customer.
    const key = role === 'driver' ? 'sharmeats.driver.locale' : 'restaurant:locale';
    await ctx.addInitScript(({ key, locale }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, locale);
    }, { key, locale });
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', error => {
    const missing = error.message.match(/(?:Unable to resolve module|Cannot find module)\s+['"]?([@\w/.-]+)/i);
    const method = error.message.match(/(?:^|\.)([A-Za-z_$][\w$]*) is not a function\b/);
    const property = error.message.match(/Cannot read properties of (?:null|undefined) \(reading '([A-Za-z_$][\w$]*)'\)/);
    if (errors.length < 12) errors.push(missing ? 'Missing module ' + missing[1]
      : method ? 'Missing JS method ' + method[1] : property ? 'Unavailable JS property ' + property[1] : 'Page exception ' + error.name);
  });
  page.on('response', async response => {
    if (response.status() < 400 || errors.length >= 12) return;
    const url = new URL(response.url());
    // Strip query strings and permit only public route identifiers. Never
    // include session headers or the fixture login in runner diagnostics.
    const route = url.origin === api.origin && url.pathname.match(/^\/(?:auth|rest)\/v1\/(?:rpc\/)?[a-z_]+/);
    if (route) {
      let detail = '';
      if (url.pathname.startsWith('/rest/v1/')) {
        const failure = await response.json().catch(() => null);
        const code = typeof failure?.code === 'string' && /^(?:[A-Z0-9]{5}|PGRST\d{3})$/.test(failure.code) ? failure.code : '';
        const column = typeof failure?.message === 'string' && failure.message.match(/^column ([a-z_][a-z_0-9]*(?:\.[a-z_][a-z_0-9]*)?) does not exist$/i);
        if (code) detail += ' ' + code;
        if (column) detail += ' missing column ' + column[1];
      }
      if (errors.length < 12) errors.push(response.status() + ' ' + route[0] + detail);
    } else if (url.origin === metro.url) errors.push(response.status() + ' Metro resource');
  });
  page.setDefaultTimeout(60000);
  page.setDefaultNavigationTimeout(150000);
  return { page, ctx, errors };
}

async function signInStaff(page, metro, role, user) {
  await page.goto(metro.url + '/signin', { waitUntil: 'domcontentloaded' });
  await page.getByTestId(role + '-email-input').fill(user.email);
  await page.getByTestId(role + '-password-input').fill(user.password);
  await page.getByTestId(role + '-signin-button').click();
  await page.waitForURL(url => url.pathname === '/home');
}

async function customer(page, metro, result) {
  const ar = result.locale === 'ar';
  const note = ar ? 'الصوص لوحده' : 'Sauce on the side';
  const removal = ar ? 'بدون: Onion' : 'No: Onion';
  await page.goto(metro.url + '/item/' + menuId, { waitUntil: 'domcontentloaded' });
  const add = page.getByTestId('item-add-to-cart');
  await add.waitFor();
  assert.equal(await add.isEnabled(), false, 'A required size is missing');
  await page.getByRole('radio', { name: 'Size: Large' }).click();
  await page.getByRole('checkbox', { name: 'Extras: Cheese' }).click();
  const increaseCheese = page.getByRole('button', { name: ar ? 'زيادة الكمية · Cheese' : 'Increase quantity · Cheese', exact: true });
  await increaseCheese.click();
  await page.getByRole('checkbox', { name: 'Ingredients: Onion' }).click();
  await page.getByRole('button', { name: ar ? 'زيادة الكمية' : 'Increase quantity', exact: true }).click();
  await page.getByLabel(ar ? 'تعليمات خاصة' : 'Special instructions', { exact: true }).fill(note);
  await add.click();
  await page.waitForFunction(() => {
    const raw = localStorage.getItem('@sharmeats:cart:v1');
    return raw && JSON.parse(raw).lines?.length === 1;
  });
  await page.goto(metro.url + '/cart', { waitUntil: 'domcontentloaded' });
  // Each disposable customer starts without a recorded terms version.
  const consent = page.getByRole('dialog');
  const agree = consent.getByRole('button', { name: ar ? 'أوافق' : 'I agree', exact: true });
  const [acceptance] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url() === api.origin + '/rest/v1/rpc/record_terms_acceptance'),
    agree.click(),
  ]);
  assert.ok(acceptance.ok(), 'The signed customer must record their own terms acceptance');
  await consent.waitFor({ state: 'hidden' });
  const dish = page.getByRole('button', { name: /^Handoff meal(?:,|$)/ });
  await dish.waitFor();
  const label = page.getByText(new RegExp(removal + '[\\s\\S]*' + note)).first();
  await label.waitFor();
  await page.getByText(/2 × Cheese/).first().waitFor();
  await dish.click();
  await page.getByLabel(ar ? /^الكمية: [٢2] · Cheese$/ : /^Quantity: 2 · Cheese$/).waitFor();
  assert.equal(await page.getByLabel(ar ? 'تعليمات خاصة' : 'Special instructions', { exact: true }).inputValue(), note);
  await page.getByTestId('item-update-cart').click();
  await page.getByTestId('cart-checkout').click();
  await page.getByTestId('checkout-place-order').waitFor();
  const summary = page.getByTestId('checkout-cart-summary');
  await summary.scrollIntoViewIfNeeded();
  await summary.getByText('Handoff meal', { exact: true }).waitFor();
  await summary.getByText(/2 × Cheese/).waitFor();
  await summary.getByText(new RegExp(removal + '[\\s\\S]*' + note)).waitFor();
  await page.screenshot({ path: resolve(output, 'customer-' + result.locale + '-checkout.png') });
  const [placement] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url() === api.origin + '/rest/v1/rpc/place_order'),
    page.getByTestId('checkout-place-order').click(),
  ]);
  assert.equal(placement.status(), 200, 'Customer checkout must create a cash order');
  const request = placement.request().postDataJSON();
  assert.equal(request.p_payment_method, 'cash_on_delivery');
  // The browser cart matches the two meals and two portions per meal on the API order.
  assert.equal(request.p_expected_total_egp, result.totalEgp);
  assert.equal(request.p_cart.length, 1);
  assert.equal(request.p_cart[0].quantity, 2);
  assert.deepEqual(request.p_cart[0].modifier_quantities, { 'e2e10000-0000-4000-8000-000000000004': 2 });
  assert.deepEqual(request.p_cart[0].expected_modifier_prices, {
    'e2e10000-0000-4000-8000-000000000003': 20, 'e2e10000-0000-4000-8000-000000000004': 30,
  });
  assert.equal(request.p_cart[0].notes, removal + '\n' + note);
  assert.equal(request.p_cart[0].expected_item_name, 'Handoff meal');
  assert.deepEqual(request.p_cart[0].expected_modifier_labels, {
    'e2e10000-0000-4000-8000-000000000003': ['Size', 'Large'],
    'e2e10000-0000-4000-8000-000000000004': ['Extras', 'Cheese'],
  });
  assert.deepEqual(request.p_cart[0].modifier_option_ids.toSorted(), [
    'e2e10000-0000-4000-8000-000000000003', 'e2e10000-0000-4000-8000-000000000004',
  ]);
  const [receipt] = await placement.json();
  assert.equal(receipt.total_egp, request.p_expected_total_egp);
  const receiptUrl = new URL('/rest/v1/orders', api.origin);
  receiptUrl.search = new URLSearchParams({ id: 'eq.' + receipt.id, select: 'id,short_code,items,total_egp' }).toString();
  const authorization = await placement.request().headerValue('authorization');
  assert.ok(authorization, 'The checkout must use the signed-in customer session');
  const readback = await fetch(receiptUrl, { redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { apikey: fixture.anonKey, Authorization: authorization } });
  assert.ok(readback.ok, 'The customer can read the placed order');
  const [snapshot] = await readback.json();
  assert.equal(snapshot.id, receipt.id);
  assert.equal(snapshot.total_egp, receipt.total_egp);
  const cheese = snapshot.items[0].modifierChoices.find(c => c.optionId === 'e2e10000-0000-4000-8000-000000000004');
  assert.equal(cheese.quantity, 2);
  assert.equal(cheese.optionName, '2 × Cheese');
  assert.equal(cheese.unitPriceDeltaEgp, 15);
  assert.equal(cheese.priceDeltaEgp, 30);
  assert.notEqual(receipt.id, result.orderId);
  browserOrderCodes.set(result.locale, snapshot.short_code);
  browserOrders.set(result.locale, receipt.id);
  saveProgress();
  await page.waitForURL(url => url.pathname === '/order/' + receipt.id);
  const tracking = page.getByTestId('order-tracking-screen');
  await tracking.getByText('Handoff meal', { exact: true }).waitFor();
  await tracking.getByText(/2 × Cheese/).first().waitFor();
  const navigationStart = performance.now();
  await page.goto(metro.url + '/order/' + result.orderId, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('order-tracking-screen').waitFor();
  const itemName = page.getByTestId('order-tracking-screen').getByText('Handoff meal', { exact: true });
  await itemName.waitFor();
  recordVisibleOrder('customer', result.locale, navigationStart);
  assert.equal(await itemName.evaluate(element => getComputedStyle(element).textAlign), ar ? 'right' : 'left',
    'The receipt item text must align with the selected language');
  await page.getByText(/Extras.*Cheese/).first().waitFor();
  await page.getByText(note, { exact: false }).first().scrollIntoViewIfNeeded();
  assert.ok((await page.locator('body').innerText()).includes(ar ? 'مدفوع' : 'Paid'));
  const caseLinkMs = await verifyOrderSupport({ page, api, orderId: result.orderId, locale: result.locale });
  responseTimes.push({ role: 'customer', locale: result.locale, metric: 'case_link_to_visible_conversation_ms', ms: caseLinkMs });
}

async function readDelivery(page, metro, role, result) {
  const id = (role === 'restaurant' && browserOrders.get(result.locale)) || result.orderId;
  const navigationStart = performance.now();
  await page.goto(metro.url + (role === 'restaurant' ? '/order/' : '/job/') + id, { waitUntil: 'domcontentloaded' });
  if (role === 'restaurant') {
    await page.getByText('Handoff meal', { exact: false }).first().waitFor();
    recordVisibleOrder(role, result.locale, navigationStart);
    await page.getByText(/Large/).first().waitFor();
    await page.getByText(/Cheese/).first().waitFor();
    await page.getByText(result.locale === 'ar' ? /الصوص لوحده/ : /Sauce on the side/).first().waitFor();
    if (browserOrders.has(result.locale)) {
      await page.getByText(/2 × Cheese/).first().waitFor();
      await page.getByText(result.locale === 'ar' ? /بدون: Onion/ : /No: Onion/).first().waitFor();
    }
  } else {
    // A cold deep link should reload this rider's own completed assignment.
    await page.getByText(/Handoff Kitchen/).first().waitFor();
    await page.getByText(result.address === 'hotel' ? /Fixture Hotel|Hotel reception/ : /شارع السلام|البيت/).first().waitFor();
    recordVisibleOrder(role, result.locale, navigationStart);
    // Drop the network as the reopened route reads its assignment. The app
    // shell remains on screen, as it does on the installed driver's phone.
    const connection = page.context();
    const assignment = url => url.origin === api.origin && url.pathname === '/rest/v1/order_assignments'
      && url.searchParams.get('order_id') === 'eq.' + id;
    const disconnect = async route => {
      await connection.setOffline(true);
      await route.abort('internetdisconnected');
    };
    await page.route(assignment, disconnect);
    let reconnectStart;
    try {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: /^(Retry|إعادة المحاولة)$/ }).waitFor();
      assert.equal(await page.evaluate(() => navigator.onLine), false);
    } finally {
      await page.unroute(assignment, disconnect);
      reconnectStart = performance.now();
      await connection.setOffline(false);
    }
    // No tap or additional navigation: the realtime/poll fallback must restore
    // the same authorized order automatically once connectivity returns.
    await page.getByText(/Handoff Kitchen/).first().waitFor();
    await page.getByText(result.address === 'hotel' ? /Fixture Hotel|Hotel reception/ : /شارع السلام|البيت/).first().waitFor();
    assert.equal(new URL(page.url()).pathname, '/job/' + id);
    recordVisibleOrder(role, result.locale, reconnectStart, 'network_restored_to_visible_job_ms');
  }
}

async function verifyChatLink(page, metro, role, result) {
  const prefix = role === 'driver' ? '/job/' : '/order/';
  const pathname = prefix + result.orderId + '/chat';
  const start = performance.now();
  await page.goto(metro.url + pathname, { waitUntil: 'domcontentloaded' });
  for (const body of result.chatBodies) await page.getByText(body, { exact: true }).waitFor();
  const other = proof.results.find(order => order.orderId !== result.orderId);
  for (const body of other.chatBodies) assert.equal(await page.getByText(body, { exact: true }).count(), 0);
  assert.equal(new URL(page.url()).pathname, pathname);
  recordVisibleOrder(role, result.locale, start, 'order_chat_link_to_visible_messages_ms');
  if (role === 'customer') return;
  const arabic = result.locale === 'ar';
  const composer = page.getByRole('textbox', { name: arabic ? 'اكتب رسالة…' : 'Type a message…', exact: true });
  await composer.waitFor();
  assert.equal(await composer.evaluate(input => getComputedStyle(input).textAlign), arabic ? 'right' : 'left');
  assert.equal(await page.getByRole('button', { name: arabic ? 'إرسال رسالة' : 'Send message', exact: true }).isDisabled(), true);
  await page.getByText(arabic ? 'العميل' : 'Customer', { exact: true }).first().waitFor();
  if (role === 'driver') await page.getByText(arabic ? 'المطعم' : 'Restaurant', { exact: true }).first().waitFor();
}

saveProgress();
const browser = await chromium.launch({ headless: true });
try {
  for (const role of roles) {
    const port = { customer: 8461, restaurant: 8462, driver: 8463 }[role];
    let metro;
    try {
      metro = await serve(role, port);
      for (const result of proof.results) {
        const user = fixture.users[role === 'customer' ? 'customer_' + result.locale : role === 'restaurant' ? 'cook' : 'driver_b'];
        let context;
        try {
          context = await openContext(browser, role, metro, user, result.locale);
          const { page } = context;
          if (role === 'customer') await customer(page, metro, result);
          else {
            await signInStaff(page, metro, role, user);
            await readDelivery(page, metro, role, result);
          }
          const dimensions = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth }));
          assert.ok(dimensions.page <= dimensions.viewport + 1, role + ' content overflows the phone viewport');
          await page.screenshot({ path: resolve(output, role + '-' + result.locale + '.png') });
          await verifyChatLink(page, metro, role, result);
          if (role === 'customer') await verifyKitchenDecision({ page, metro, api, fixture, locale:result.locale, output });
          completed.push({ role, customerLocale: result.locale, deliveredOrderId: result.orderId,
            browserCheckoutOrderId: browserOrders.get(result.locale) });
          console.log('PASS browser', role, result.locale);
        } catch (error) {
          recordFailure(role, result.locale, error);
          if (context) {
            const { page, errors } = context;
            if (errors.length) console.error(role, result.locale, errors.join(', '));
            await page.screenshot({ path: resolve(output, role + '-' + result.locale + '-failure.png'),
              mask: [page.locator('input[type="password"], input[type="email"]'), page.getByTestId(role + '-email-input')] }).catch(() => {});
          }
        } finally {
          await context?.ctx.close();
          saveProgress();
        }
      }
    } catch (error) {
      recordFailure(role, 'startup', error);
      saveProgress();
    } finally { metro?.close(); }
  }
  if (failures.length) process.exitCode = 1;
} finally { await browser.close(); }
