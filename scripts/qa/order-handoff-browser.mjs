// Browser acceptance on the actual Expo React Native Web routes. This consumes
// the synthetic logins and matching receipts from order-handoff.mjs. The only
// network hosts allowed are the test Metro server and the local Supabase API.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { verifyDriverPickupDecision } from './driver-pickup-decision.mjs';
import { verifyKitchenDecision } from './order-decision-browser.mjs';
import { verifySavedRecovery } from './customer-saved-browser.mjs';
import { verifyCustomerMenuStock } from './customer-menu-stock-browser.mjs';
import { verifyCheckoutAvailability, verifySavedAddressRecovery } from './order-availability-browser.mjs';
import { verifyScheduledKitchen } from './restaurant-scheduled-kitchen.mjs';
import { verifyRestaurantStock } from './order-restaurant-stock-browser.mjs';
import { verifyCustomerMapRecovery } from './customer-map-tiles.mjs';
import { verifyChangedDeliveryWindow } from './customer-scheduled-recovery.mjs';
import { verifyPortionReceipt, verifyPortionRequest, verifyPortionRows } from './order-portion-distribution.mjs';
import { createOrderRoleBrowser } from './order-role-browser.mjs';
import { verifyOrderSupport } from './order-support-browser.mjs';
import { verifyPhoneChat } from './order-chat-browser.mjs';

const loader = createRequire(import.meta.url);
const { chromium } = loader(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const fixture = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
const proof = JSON.parse(readFileSync(process.env.E2E_EVIDENCE_PATH, 'utf8'));
const api = new URL(fixture.url);
const { serve, openContext, signInStaff, signInCustomer } = createOrderRoleBrowser(fixture);
assert.ok(api.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(api.hostname) && api.port === '54321');
assert.deepEqual(proof.results.map(r => r.locale), ['ar', 'en']);
const output = resolve(process.env.E2E_BROWSER_ARTIFACTS ?? 'browser-artifacts');
mkdirSync(output, { recursive: true });
const menuId = 'e2e10000-0000-4000-8000-000000000002';
const roles = process.env.E2E_BROWSER_ROLE ? [process.env.E2E_BROWSER_ROLE] : ['customer', 'restaurant', 'driver'];
assert.ok(roles.every(role => ['customer', 'driver', 'restaurant'].includes(role)));
const completed = [];
const customerChecks = [];
const responseTimes = [];
function recordVisibleOrder(role, locale, start, metric = 'navigation_to_visible_order_ms') {
  responseTimes.push({ role, locale, metric, ms: Math.round(performance.now() - start) });
}
const browserCheckouts = new Map();
const failures = [];

function recordFailure(role, locale, error, check) {
  let detail = String(error.message).split('\n').slice(0, 8).join('\n');
  for (const user of Object.values(fixture.users)) {
    detail = detail.replaceAll(user.email, '[fixture login]').replaceAll(user.password, '[redacted]');
  }
  failures.push({ role, customerLocale: locale, check });
  console.error('FAIL browser', role, locale, check ?? '', detail);
}

function saveProgress() {
  writeFileSync(resolve(output, 'browser-evidence.json'), JSON.stringify({
    scope: 'React Native Web / Chromium / loopback Supabase', completed, customerChecks, failures, responseTimes,
    timingScope: { server: 'Expo Metro development', backend: 'loopback Supabase', viewport: { width: 390, height: 844 } },
    checkoutOrders: Array.from(browserCheckouts, ([customerLocale, order]) => ({ customerLocale, ...order })),
  }, null, 2) + '\n');
}

async function placeBrowserOrder(page, metro, result, onPlaced) {
  const ar = result.locale === 'ar';
  const note = ar ? 'الصوص لوحده' : 'Sauce on the side';
  const removal = ar ? 'بدون: Onion' : 'No: Onion';
  await page.goto(metro.url + '/item/' + menuId, { waitUntil: 'domcontentloaded' });
  const add = page.getByTestId('item-add-to-cart');
  // Before a required choice, the footer guides the customer to that group.
  // Wait for the profile read so a transient loading state cannot pass this check.
  const chooseSize = add.and(page.getByRole('button', {
    name: ar ? 'اختار Size' : 'Choose Size', exact: true, disabled: false,
  }));
  const large = page.getByRole('radio', { name: 'Size: Large' });
  const storedCart = () => page.evaluate(() => localStorage.getItem('@sharmeats:cart:v1'));
  await chooseSize.waitFor();
  assert.ok(await add.isEnabled(), 'The required size action must be available');
  const before = await storedCart();
  assert.equal(JSON.parse(before ?? '{}').lines?.length ?? 0, 0, 'Start with an empty basket');
  await chooseSize.click();
  await chooseSize.waitFor();
  assert.equal(new URL(page.url()).pathname, '/item/' + menuId, 'Choosing a size must stay on this dish');
  assert.equal(await large.isChecked(), false, 'Guidance must not choose a size for the customer');
  assert.equal(await storedCart(), before, 'Guidance must not write an incomplete meal to the basket');
  await large.click();
  assert.ok(await large.isChecked(), 'The customer selected the required size');
  await page.getByRole('checkbox', { name: 'Extras: Cheese' }).click();
  const increaseCheese = page.getByRole('button', { name: ar ? 'زيادة الكمية · Cheese' : 'Increase quantity · Cheese', exact: true });
  await page.getByRole('checkbox', { name: 'Ingredients: Onion' }).click();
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
  await dish.click();
  await page.getByLabel(ar ? /^الكمية: [١1] · Cheese$/ : /^Quantity: 1 · Cheese$/).waitFor();
  await increaseCheese.click();
  await page.getByLabel(ar ? /^الكمية: [٢2] · Cheese$/ : /^Quantity: 2 · Cheese$/).waitFor();
  assert.equal(await page.getByLabel(ar ? 'تعليمات خاصة' : 'Special instructions', { exact: true }).inputValue(), note);
  await page.getByTestId('item-update-cart').click();
  await page.getByText(/2 × Cheese/).first().waitFor();

  // Add the same dish with a single extra on each meal, and no removal or note.
  await page.goto(metro.url + '/item/' + menuId, { waitUntil: 'domcontentloaded' });
  await page.getByRole('radio', { name: 'Size: Large' }).click();
  await page.getByRole('checkbox', { name: 'Extras: Cheese' }).click();
  await page.getByRole('button', { name: ar ? 'زيادة الكمية' : 'Increase quantity', exact: true }).click();
  await add.click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('@sharmeats:cart:v1') ?? '{}').lines?.length === 2);
  await page.goto(metro.url + '/cart', { waitUntil: 'domcontentloaded' });
  const doubleExtra = page.getByRole('button', { name: /^Handoff meal,.*2 × Cheese/ });
  const singleExtra = page.getByRole('button', { name: /^Handoff meal,.*Large · Cheese · Onion,/ });
  await Promise.all([doubleExtra.waitFor(), singleExtra.waitFor()]);
  const doubleLabel = await doubleExtra.getAttribute('aria-label');
  const singleLabel = await singleExtra.getAttribute('aria-label');
  assert.match(doubleLabel, ar ? /الكمية [1١]/ : /Quantity 1/);
  assert.match(singleLabel, ar ? /الكمية [2٢]/ : /Quantity 2/);
  assert.ok(singleLabel.includes(ar ? 'لكل وجبة · Large · Cheese · Onion' : 'Per meal · Large · Cheese · Onion'));
  assert.ok(doubleLabel.includes(note) && !singleLabel.includes(note));
  const [feasibility] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url() === api.origin + '/rest/v1/rpc/delivery_feasibility'),
    page.getByTestId('cart-checkout').click(),
  ]);
  assert.ok(feasibility.ok());
  const [routeEstimate] = await feasibility.json();
  assert.ok(routeEstimate.in_range && Number.isInteger(routeEstimate.eta_minutes) && routeEstimate.eta_minutes > 0);
  const minutes = new Intl.NumberFormat(ar ? 'ar-EG' : 'en-US').format(routeEstimate.eta_minutes);
  await page.getByTestId('checkout-delivery-preview').getByText(ar ? 'التوصيل المتوقع خلال ' + minutes + ' دقيقة'
    : 'Estimated delivery in ' + minutes + ' min', { exact: true }).waitFor();
  await page.getByTestId('checkout-place-order').waitFor();
  const summary = page.getByTestId('checkout-cart-summary');
  await summary.scrollIntoViewIfNeeded();
  await summary.getByText('Handoff meal', { exact: true }).first().waitFor();
  await verifyPortionRows(summary.getByTestId(/^checkout-line-/), note, true);
  await summary.getByText('Large · Cheese · Onion', { exact: true }).waitFor();
  await summary.getByText(/2 × Cheese/).waitFor();
  await summary.getByText(new RegExp(removal + '[\\s\\S]*' + note)).waitFor();
  await page.screenshot({ path: resolve(output, 'customer-' + result.locale + '-checkout.png') });
  const savedBasket = await page.evaluate(() => JSON.parse(localStorage.getItem('@sharmeats:cart:v1')));
  const [placement] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url() === api.origin + '/rest/v1/rpc/place_order'),
    page.getByTestId('checkout-place-order').click(),
  ]);
  assert.equal(placement.status(), 200, 'Customer checkout must create a cash order');
  const request = placement.request().postDataJSON();
  assert.equal(request.p_payment_method, 'cash_on_delivery');
  verifyPortionRequest(request.p_cart, removal + '\n' + note);
  const [receipt] = await placement.json();
  assert.equal(receipt.total_egp, request.p_expected_total_egp);
  const receiptUrl = new URL('/rest/v1/orders', api.origin);
  receiptUrl.search = new URLSearchParams({ id: 'eq.' + receipt.id, select: 'id,short_code,eta_at,items,subtotal_egp,delivery_fee_egp,tax_egp,service_fee_egp,small_order_fee_egp,tip_egp,discount_egp,total_egp' }).toString();
  const authorization = await placement.request().headerValue('authorization');
  assert.ok(authorization, 'The checkout must use the signed-in customer session');
  const readback = await fetch(receiptUrl, { redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { apikey: fixture.anonKey, Authorization: authorization } });
  assert.ok(readback.ok, 'The customer can read the placed order');
  const [snapshot] = await readback.json();
  assert.equal(snapshot.id, receipt.id);
  assert.equal(snapshot.total_egp, receipt.total_egp);
  verifyPortionReceipt(snapshot, removal + '\n' + note);
  assert.notEqual(receipt.id, result.orderId);
  browserCheckouts.set(result.locale, {
    browserCheckoutOrderId: receipt.id, shortCode: snapshot.short_code,
    subtotalEgp: snapshot.subtotal_egp, totalEgp: snapshot.total_egp,
    lines: snapshot.items.map(line => ({
      meals: line.quantity,
      cheesePortionsPerMeal: line.modifierChoices.find(choice => choice.optionId === 'e2e10000-0000-4000-8000-000000000004').quantity ?? 1,
      lineTotalEgp: line.lineTotalEgp,
    })),
  });
  saveProgress();
  onPlaced({ receiptId: receipt.id, etaAt: snapshot.eta_at, key: request.p_idempotency_key, basket: savedBasket });
  await page.waitForURL(url => url.pathname === '/order/' + receipt.id);
  await page.getByTestId('order-tracking-screen').getByText('Handoff meal', { exact: true }).first().waitFor();
}

async function readPaidReceipt(page, metro, result) {
  const ar = result.locale === 'ar';
  const note = ar ? 'الصوص لوحده' : 'Sauce on the side';
  const navigationStart = performance.now();
  await page.goto(metro.url + '/order/' + result.orderId, { waitUntil: 'domcontentloaded' });
  await page.getByTestId('order-tracking-screen').waitFor();
  const itemName = page.getByTestId('order-tracking-screen').getByText('Handoff meal', { exact: true });
  await itemName.waitFor();
  recordVisibleOrder('customer', result.locale, navigationStart);
  const terminal = page.getByTestId('order-terminal-heading');
  await terminal.getByRole('heading', { name: ar ? 'تم التسليم' : 'Delivered', exact: true }).waitFor();
  await terminal.getByText(ar ? 'إيصال الطلب' : 'Order receipt', { exact: true }).waitFor();
  await page.getByTestId('order-receipt-event-time').waitFor();
  assert.equal(await page.getByTestId('order-active-promise').count(), 0);
  await terminal.scrollIntoViewIfNeeded();
  await page.screenshot({ path: resolve(output, 'receipt-delivered-' + result.locale + '.png') });
  assert.equal(await itemName.evaluate(element => getComputedStyle(element).textAlign), ar ? 'right' : 'left',
    'The receipt item text must align with the selected language');
  await page.getByText(/Extras.*Cheese/).first().waitFor();
  await page.getByText(note, { exact: false }).first().scrollIntoViewIfNeeded();
  assert.ok((await page.locator('body').innerText()).includes(ar ? 'مدفوع' : 'Paid'));
}

// Independent failures keep their own evidence and fail the workflow. A fresh
// authenticated context also isolates tabs, persisted carts, permissions and
// request interception between scenarios that exercise the same customer.
async function verifyBrowseCatalogRecovery(page, metro, locale) {
  const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
  const catalogGet = url => url.origin === api.origin && url.pathname === '/rest/v1/restaurants'
    && url.searchParams.get('is_active') === 'eq.true' && url.searchParams.get('vertical_id') === 'eq.food'
    && url.searchParams.get('order') === 'rating.desc,id.asc';
  let response = 'empty';
  let failedRequests = 0;
  const stub = async route => {
    if (route.request().method() !== 'GET' || response === 'real') return route.fallback();
    if (response === 'error') failedRequests += 1;
    await route.fulfill({
      status: response === 'empty' ? 200 : 503,
      headers: { 'access-control-allow-origin': '*' },
      json: response === 'empty' ? [] : { message: 'Disposable catalog unavailable' },
    });
  };
  const empty = page.getByTestId('browse-catalog-empty');
  const error = page.getByTestId('browse-catalog-error');
  await page.route(catalogGet, stub);
  try {
    await page.goto(metro.url + '/browse', { waitUntil: 'domcontentloaded' });
    await empty.getByText(labels['home.emptyBody'], { exact: true }).waitFor();
    assert.equal(await error.count(), 0, 'A successful empty catalog is not a network error');

    response = 'error';
    await empty.getByRole('button', { name: labels['common.retry'], exact: true }).click();
    await error.waitFor();
    assert.ok(failedRequests > 0 && await empty.count() === 0, 'A catalog network error is not an empty search');
    const search = page.getByPlaceholder(labels['home.searchHint'], { exact: true });
    await search.fill('Handoff Kitchen');
    response = 'real';
    await error.getByRole('button', { name: labels['common.retry'], exact: true }).click();
    await page.getByRole('button', { name: /^Handoff Kitchen,/ }).waitFor();
    await error.waitFor({ state: 'hidden' });
    assert.equal(await search.inputValue(), 'Handoff Kitchen');
  } finally {
    await page.unroute(catalogGet, stub);
  }
}

async function verifyCustomer(browser, metro, user, result) {
  const { locale, orderId } = result;
  const previousFailures = failures.length;
  const session = await signInCustomer(user);
  async function check(name, run) {
    let context;
    try {
      context = await openContext(browser, 'customer', metro, user, locale, session);
      await run(context.page);
      customerChecks.push({ locale, check: name, status: 'passed' });
      console.log('PASS customer', locale, name);
    } catch (error) {
      recordFailure('customer', locale, error, name);
      customerChecks.push({ locale, check: name, status: 'failed' });
      if (context) {
        if (context.errors.length) console.error('customer', locale, name, context.errors.join(', '));
        await context.page.screenshot({ path: resolve(output, 'customer-' + locale + '-' + name + '-failure.png'),
          mask: [context.page.locator('input[type="password"], input[type="email"]')] }).catch(() => {});
      }
    } finally {
      await context?.ctx.close();
      saveProgress();
    }
  }
  let checkout;
  await check('checkout', page => placeBrowserOrder(page, metro, result, placed => { checkout = placed; }));
  if (checkout) {
    await check('customized-receipt', async page => {
      await page.goto(metro.url + '/order/' + checkout.receiptId, { waitUntil: 'domcontentloaded' });
      const tracking = page.getByTestId('order-tracking-screen');
      await tracking.getByText('Handoff meal', { exact: true }).first().waitFor();
      const activeTiming = page.getByTestId('order-active-promise');
      await activeTiming.waitFor();
      const expectedTimes = await page.evaluate(({ etaAt, locale }) => {
        const at = Date.parse(etaAt);
        const format = new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : locale, {
          timeZone: 'Africa/Cairo', weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
        });
        return [at, at + 15 * 60_000].map(time => format.format(time));
      }, { etaAt: checkout.etaAt, locale });
      const promise = await activeTiming.textContent();
      for (const time of expectedTimes) assert.ok(promise.includes(time), 'The receipt must show the recorded Cairo promise and grace deadline');
      await activeTiming.scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(output, 'receipt-active-' + locale + '.png') });
      assert.equal(await page.getByTestId('order-terminal-heading').count(), 0);
      await verifyPortionRows(tracking.getByTestId(/^receipt-line-/), locale === 'ar' ? 'الصوص لوحده' : 'Sauce on the side', true);
      await tracking.getByText(/2 × Cheese/).first().waitFor();
    });
    await check('scheduled-window-recovery', page => verifyChangedDeliveryWindow({
      page, metro, fixture, locale, output, ...checkout,
    }));
    await check('address-recovery', async page => {
      await page.goto(metro.url + '/order/' + checkout.receiptId, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('order-tracking-screen').waitFor();
      await verifySavedAddressRecovery({ page, metro, locale, output, basket: checkout.basket });
    });
    await check('availability', async page => {
      // Initialize the app origin before restoring the saved placement attempt.
      await page.goto(metro.url + '/order/' + checkout.receiptId, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('order-tracking-screen').waitFor();
      await verifyCheckoutAvailability({ page, metro, fixture, locale, output, ...checkout });
    });
  } else {
    for (const name of ['customized-receipt', 'scheduled-window-recovery', 'address-recovery', 'availability']) {
      customerChecks.push({ locale, check: name, status: 'blocked', prerequisite: 'checkout' });
    }
  }
  await check('map-recovery', page => verifyCustomerMapRecovery({ page, metro, locale, output, orderId: checkout?.receiptId ?? orderId }));
  await check('paid-receipt', async page => {
    await readPaidReceipt(page, metro, result);
    await verifyPhoneWidth(page, 'customer');
    await page.screenshot({ path: resolve(output, 'customer-' + locale + '.png') });
  });
  await check('support', async page => {
    await page.goto(metro.url + '/order/' + orderId, { waitUntil: 'domcontentloaded' });
    const caseLinkMs = await verifyOrderSupport({ page, api, orderId, locale });
    responseTimes.push({ role: 'customer', locale, metric: 'case_link_to_visible_conversation_ms', ms: caseLinkMs });
  });
  await check('order-chat', async page => {
    await verifyChatLink(page, metro, 'customer', result);
    await verifyPhoneChat({ page, api, fixture, role: 'customer', result, output, responseTimes });
  });
  await check('kitchen-decision', page => verifyKitchenDecision({ page, metro, api, fixture, locale, output }));
  await check('saved-recovery', page => verifySavedRecovery({ page, metro, fixture, locale, output }));
  await check('menu-stock', page => verifyCustomerMenuStock({ page, metro, fixture, locale, output }));
  await check('browse-catalog-recovery', page => verifyBrowseCatalogRecovery(page, metro, locale));
  return previousFailures === failures.length;
}

async function verifyPhoneWidth(page, role) {
  const dimensions = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth }));
  assert.ok(dimensions.page <= dimensions.viewport + 1, role + ' content overflows the phone viewport');
}

async function readDelivery(page, metro, role, result) {
  const id = (role === 'restaurant' && browserCheckouts.get(result.locale)?.browserCheckoutOrderId) || result.orderId;
  const navigationStart = performance.now();
  await page.goto(metro.url + (role === 'restaurant' ? '/order/' : '/job/') + id, { waitUntil: 'domcontentloaded' });
  if (role === 'restaurant') {
    await page.getByText('Handoff meal', { exact: false }).first().waitFor();
    recordVisibleOrder(role, result.locale, navigationStart);
    await page.getByText(/Large/).first().waitFor();
    await page.getByText(/Cheese/).first().waitFor();
    await page.getByText(result.locale === 'ar' ? /الصوص لوحده/ : /Sauce on the side/).first().waitFor();
    if (browserCheckouts.has(result.locale)) {
      await verifyPortionRows(page.getByTestId(/^kitchen-line-/), result.locale === 'ar' ? 'الصوص لوحده' : 'Sauce on the side', false);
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

async function checkDriverPickupDecision(browser, metro, locale) {
  const user = fixture.users['pickup_driver_' + locale];
  let context;
  try {
    context = await openContext(browser, 'driver', metro, user, locale);
    await context.ctx.grantPermissions(['geolocation'], { origin: metro.url });
    await context.ctx.setGeolocation({ latitude: 27.9107, longitude: 34.3305, accuracy: 8 });
    await signInStaff(context.page, metro, 'driver', user);
    await verifyDriverPickupDecision({ page: context.page, metro, fixture, locale, output });
    console.log('PASS driver held pickup and reconnected bag', locale);
  } catch (error) {
    recordFailure('driver-pickup-decision', locale, error);
    await context?.page.screenshot({ path: resolve(output, 'driver-pickup-decision-failed-' + locale + '.png'),
      mask: [context.page.locator('input[type="password"], input[type="email"]')] }).catch(() => {});
  } finally {
    await context?.ctx.close();
    saveProgress();
  }
}

async function checkScheduledKitchen(browser, metro, user, locale) {
  let context;
  try {
    context = await openContext(browser, 'restaurant', metro, user, locale);
    await signInStaff(context.page, metro, 'restaurant', user);
    await verifyScheduledKitchen({ page: context.page, metro, locale, fixture, output });
    console.log('PASS restaurant scheduled kitchen', locale);
  } catch (error) {
    recordFailure('restaurant', locale, error, 'scheduled-kitchen');
    if (context) {
      if (context.errors.length) console.error('restaurant scheduled kitchen', locale, context.errors.join(', '));
      await context.page.screenshot({ path: resolve(output, 'restaurant-schedule-' + locale + '-failure.png'),
        mask: [context.page.locator('input[type="password"], input[type="email"]')] }).catch(() => {});
    }
  } finally {
    await context?.ctx.close();
    saveProgress();
  }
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
          if (role === 'customer') {
            if (!await verifyCustomer(browser, metro, user, result)) continue;
          } else {
            context = await openContext(browser, role, metro, user, result.locale);
            const { page } = context;
            await signInStaff(page, metro, role, user);
            await readDelivery(page, metro, role, result);
            await verifyPhoneWidth(page, role);
            await page.screenshot({ path: resolve(output, role + '-' + result.locale + '.png') });
            await verifyChatLink(page, metro, role, result);
            if (role === 'restaurant') await verifyPhoneChat({ page, api, fixture, role, result, output, responseTimes });
            if (role === 'restaurant') await verifyRestaurantStock({ page, metro, api, locale: result.locale, output });
          }
          completed.push({ role, customerLocale: result.locale, deliveredOrderId: result.orderId,
            browserCheckoutOrderId: browserCheckouts.get(result.locale)?.browserCheckoutOrderId });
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
        if (role === 'restaurant') await checkScheduledKitchen(browser, metro, user, result.locale);
        if (role === 'driver') await checkDriverPickupDecision(browser, metro, result.locale);
      }
    } catch (error) {
      recordFailure(role, 'startup', error);
      saveProgress();
    } finally { metro?.close(); }
  }
  if (failures.length) process.exitCode = 1;
} finally { await browser.close(); }
