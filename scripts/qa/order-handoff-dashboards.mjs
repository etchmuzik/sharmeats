import { verifyScorecardAuthority } from './scorecard-authority.mjs';
import { verifyOperatorOfferRecovery } from './operator-offer-recovery-browser.mjs';
import { verifyScheduledDispatch } from './order-scheduled-dispatch-browser.mjs';
// Check the same two browser-placed orders through both Next.js dashboards,
// using separate signed-in roles against the disposable Supabase API.
import { verifyPortionRows } from './order-portion-distribution.mjs';
import assert from 'node:assert/strict';
import { verifyPhoneBoards } from './order-handoff-phone.mjs';
import { verifyMerchantScorecards, verifyScorecards } from './scorecards-browser.mjs';
import { signedDashboardAdmin, verifyOperatorSupportRun } from './operator-support-browser.mjs';
import { verifyBrowserDeliveries } from './order-browser-deliveries.mjs';
import { verifyMerchantItemReview } from './merchant-item-review-browser.mjs';
import { verifyMerchantHours } from './merchant-service-hours.mjs';
import { verifyMerchantDishStock } from './merchant-dish-stock.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const output = process.env.E2E_BROWSER_ARTIFACTS;
const fixture = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
const api = new URL(fixture.url);
assert.equal(api.origin, 'http://127.0.0.1:54321');
const evidence = JSON.parse(readFileSync(join(output, 'browser-evidence.json'), 'utf8'));
const orders = evidence.checkoutOrders;
assert.ok(Array.isArray(orders), 'Read browser-confirmed checkout orders');
const root = fileURLToPath(new URL('../../apps/', import.meta.url));
const checked = [];
const responseTimes = [];
const handoffFailures = [];
const desktopViewport = { width: 1280, height: 900 };

async function startDashboard(surface, port) {
  const cwd = join(root, surface);
  const build = spawn('npm', ['run', 'build:export'], {
    cwd, stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
      SENTRY_AUTH_TOKEN: '', NEXT_PUBLIC_SENTRY_DSN: '',
      NEXT_PUBLIC_SUPABASE_URL: api.origin, NEXT_PUBLIC_SUPABASE_ANON_KEY: fixture.anonKey },
  });
  const [code] = await once(build, 'exit');
  assert.equal(code, 0, surface + ' production export');
  // Both deployments serve directory indexes from out/ with trailing-slash routes.
  const child = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', join(cwd, 'out')], {
    cwd, stdio: 'ignore', detached: true,
  });
  const origin = 'http://127.0.0.1:' + port;
  const stop = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
  const deadline = Date.now() + 90000;
  while (child.exitCode === null && Date.now() < deadline) {
    if (await fetch(origin + '/index.html', { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false)) {
      return { origin, stop };
    }
    await delay(400);
  }
  stop();
  throw new Error(surface + ' did not start');
}

async function openBoard(browser, origin, role, locale, viewport = desktopViewport) {
  const account = fixture.users[role];
  const auth = await fetch(api.origin + '/auth/v1/token?grant_type=password', {
    method: 'POST', redirect: 'error', headers: { apikey: fixture.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  assert.equal(auth.status, 200, 'Dashboard fixture login');
  const session = await auth.json();
  assert.equal(session.user.id, account.id);
  const ctx = await browser.newContext({ viewport, isMobile: viewport !== desktopViewport, hasTouch: viewport !== desktopViewport, locale: locale === 'ar' ? 'ar-EG' : 'en-US',
    serviceWorkers: 'block', permissions: [] });
  ctx.setDefaultTimeout(45000);
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url());
    return [origin, api.origin].includes(url.origin) || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
  });
  await ctx.addInitScript(({ session, locale, origin }) => {
    if (location.origin !== origin) return;
    if (!localStorage.getItem('sb-127-auth-token')) localStorage.setItem('sb-127-auth-token', JSON.stringify(session));
    localStorage.setItem('dispatch-language', locale);
    localStorage.setItem('sharmeats.merchant.language', locale);
  }, { session, locale, origin });
  const page = await ctx.newPage();
  return { ctx, page };
}

async function checkOrder(browser, sites, row) {
  const { browserCheckoutOrderId: id, customerLocale: locale } = row;
  assert.match(id, /^[0-9a-f-]{36}$/);
  const arabic = locale === 'ar';
  const merchant = await openBoard(browser, sites.merchant.origin, 'cook', locale);
  const ops = await openBoard(browser, sites.ops.origin, 'ops', locale);
  try {
    const ticket = merchant.page.locator('#order-' + id);
    const board = ops.page.locator('.dispatch-board');
    assert.ok(row.shortCode, 'Merchant and dispatch must observe the same browser order');
    const opsTicket = board.locator('article').filter({ has: ops.page.getByText(row.shortCode, { exact: true }) }).last();
    const navigation = await Promise.allSettled([
      [merchant.page, sites.merchant.origin, 'merchant', ticket.getByText('Handoff meal', { exact: true }).first()],
      [ops.page, sites.ops.origin, 'dispatch', opsTicket.getByText('Handoff Kitchen', { exact: true })],
    ].map(async ([page, origin, surface, target]) => {
      const start = performance.now();
      const apiOutcomes = [];
      const pendingReads = new Set();
      const observe = response => {
        const url = new URL(response.url());
        if (url.origin !== api.origin || response.request().method() !== 'GET') return;
        if (!['/rest/v1/merchant_staff', '/rest/v1/orders'].includes(url.pathname)) return;
        const outcome = { route: url.pathname, status: response.status() };
        apiOutcomes.push(outcome);
        if (url.pathname !== '/rest/v1/orders' || !response.ok()) return;
        // Record only the disposable order's presence and status, never response
        // bodies, credentials, request URLs, or other orders.
        const read = response.json().then(rows => {
          if (Array.isArray(rows)) {
            const order = rows.find(row => row?.id === id);
            outcome.targetStatus = order ? order.status ?? 'present' : 'absent';
          }
        }).catch(() => { outcome.targetStatus = 'unreadable'; });
        pendingReads.add(read);
        void read.finally(() => pendingReads.delete(read));
      };
      page.on('response', observe);
      try {
        await page.goto(origin + '/#order-' + id, { waitUntil: 'domcontentloaded' });
        await target.waitFor();
        await page.waitForFunction(orderId => document.activeElement?.id === 'order-' + orderId, id);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
          'Desktop ' + surface + ' must fit the viewport');
        responseTimes.push({ locale, surface, viewport: desktopViewport, metric: 'navigation_to_visible_order_ms', ms: Math.round(performance.now() - start) });
      } catch (error) {
        await Promise.race([Promise.allSettled([...pendingReads]), delay(1000)]);
        const evidence = {
          locale, surface, pathname: new URL(page.url()).pathname,
          renderedTicket: (await page.locator('#order-' + id).count().catch(() => 0)) > 0,
          targetMatches: await target.count().catch(() => null),
          apiOutcomes: apiOutcomes.slice(-8),
        };
        handoffFailures.push(evidence);
        console.error('Dashboard handoff failure:', JSON.stringify(evidence));
        await page.screenshot({ path: join(output, surface + '-' + locale + '-navigation-failure.png'), timeout: 3000,
          mask: [page.locator('input[type="password"], input[type="email"]')] }).catch(() => {});
        throw error;
      } finally {
        page.off('response', observe);
      }
    }));
    const failedNavigation = navigation.filter(result => result.status === 'rejected');
    if (failedNavigation.length) throw new AggregateError(failedNavigation.map(result => result.reason), locale + ' dashboard navigation failed');
    for (const text of ['Size: Large', 'Extras: 2 × Cheese', arabic ? 'الصوص لوحده' : 'Sauce on the side',
      arabic ? 'بدون: Onion' : 'No: Onion']) await ticket.getByText(text, { exact: false }).first().waitFor();
    await verifyPortionRows(ticket.locator('.ticket-items > div'), arabic ? 'الصوص لوحده' : 'Sauce on the side', false);
    assert.equal((await ticket.locator('.ticket-code').innerText()).trim(), row.shortCode);
    for (const view of [ticket, board]) assert.equal(await view.getAttribute('dir'), arabic ? 'rtl' : 'ltr');

    // Accept if the kitchen's configured automatic acceptance hasn't acted yet.
    const accept = ticket.getByRole('button', { name: arabic ? 'قبول' : 'Accept', exact: true });
    if (await accept.isVisible()) await accept.click();
    const prepare = ticket.getByRole('button', { name: arabic ? 'بدء التحضير' : 'Start preparing', exact: true });
    await prepare.waitFor();
    const actionStart = performance.now();
    const [advance] = await Promise.all([
      merchant.page.waitForResponse(response => response.url() === api.origin + '/rest/v1/rpc/advance_order_status'
        && response.request().postDataJSON()?.p_new_status === 'preparing'),
      prepare.click(),
    ]);
    assert.ok(advance.ok(), 'Merchant must be authorized to start preparation');
    await Promise.all([
      ['merchant', ticket.getByRole('button', { name: arabic ? 'الطلب جاهز' : 'Mark ready', exact: true })],
      ['dispatch', opsTicket.getByText(arabic ? 'قيد التجهيز' : 'Preparing', { exact: true })],
    ].map(async ([surface, target]) => {
      await target.waitFor();
      responseTimes.push({ locale, surface, viewport: desktopViewport, metric: 'start_preparation_to_visible_update_ms', ms: Math.round(performance.now() - actionStart) });
    }));
    for (const [name, view] of [['merchant', merchant.page], ['dispatch', ops.page]]) {
      await view.screenshot({ path: join(output, name + '-' + locale + '-handoff.png') });
    }
    checked.push({ locale, orderId: id, viewport: desktopViewport, merchantAction: 'preparing', dispatchObserved: 'preparing' });
    console.log('PASS merchant and dispatch', locale);
  } finally { await Promise.all([merchant.ctx.close(), ops.ctx.close()]); }
}

const browser = await chromium.launch({ headless: true });
const phoneBrowser = await chromium.launch({ headless: true, args: ['--blink-settings=minimumFontSize=24,minimumLogicalFontSize=24'] });
const sites = {};
try {
  sites.merchant = await startDashboard('merchant-web', 3187);
  sites.ops = await startDashboard('admin-web', 3188);
  const failures = [];
  const readyOrders = [];
  for (const locale of ['ar', 'en']) {
    try {
      const row = orders.find(order => order.customerLocale === locale);
      assert.ok(row, 'No confirmed browser checkout for ' + locale);
      await checkOrder(browser, sites, row);
      await verifyPhoneBoards({ browser: phoneBrowser, sites, row, openBoard, output, api, responseTimes, checked });
      readyOrders.push(row);
    } catch (error) { failures.push(error); }
  }
  try {
    const admin = await signedDashboardAdmin(fixture);
    try { await verifyScorecardAuthority({ fixture, output, admin }); }
    catch (error) { failures.push(error); }
    try { checked.push(...await verifyOperatorSupportRun({ browser, origin: sites.ops.origin, fixture, output, admin })); }
    catch (error) { failures.push(error); }
    try { await verifyScorecards({ browser: phoneBrowser, origin: sites.ops.origin, fixture, output, session: admin.session }); }
    catch (error) { failures.push(error); }
  } catch (error) { failures.push(error); }
  try { await verifyMerchantScorecards({ browser: phoneBrowser, origin: sites.merchant.origin, openBoard, fixture, output }); }
  catch (error) { failures.push(error); }
  if (readyOrders.length) {
    try { await verifyBrowserDeliveries({ browser, sites, openBoard, fixture, orders: readyOrders, output, api }); }
    catch (error) { failures.push(error); }
  }
  try { await verifyMerchantItemReview({ browser: phoneBrowser, origin: sites.merchant.origin, openBoard, api, fixture, output }); }
  catch (error) { failures.push(error); }
  try { await verifyMerchantHours({ browser: phoneBrowser, origin: sites.merchant.origin, openBoard, api, fixture, output }); }
  catch (error) { failures.push(error); }
  try { await verifyMerchantDishStock({ browser: phoneBrowser, origin: sites.merchant.origin, openBoard, api, fixture, output }); }
  catch (error) { failures.push(error); }
  try { await verifyOperatorOfferRecovery({ browser: phoneBrowser, origin: sites.ops.origin, openBoard, fixture, output }); }
  catch (error) { failures.push(error); }
  try { await verifyScheduledDispatch({ browser: phoneBrowser, origin: sites.ops.origin, merchantOrigin: sites.merchant.origin, openBoard, fixture, output }); }
  catch (error) { failures.push(error); }
  if (failures.length) throw new AggregateError(failures, 'Dashboard acceptance failed');
} finally {
  sites.ops?.stop();
  sites.merchant?.stop();
  await Promise.all([browser.close(), phoneBrowser.close()]);
  writeFileSync(join(output, 'dashboard-evidence.json'), JSON.stringify({ checked, responseTimes, handoffFailures, timingScope: {
    build: 'Next.js production static export using npm run build:export',
    serving: 'Directory indexes on loopback HTTP with trailing-slash routes',
    backend: 'Disposable loopback Supabase', samplesPerLocaleAndViewport: 1,
    browser: 'Fresh authenticated Chromium context per dashboard, locale and viewport, with HTTP cache disabled by Playwright routing',
  } }, null, 2));
}
