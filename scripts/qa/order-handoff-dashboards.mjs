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
const desktopViewport = { width: 1280, height: 900 };

async function startDashboard(surface, port, buildExport = true) {
  const cwd = join(root, surface);
  if (buildExport) {
    const build = spawn('npm', ['run', 'build:export'], {
      cwd, stdio: 'inherit',
      env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
        SENTRY_AUTH_TOKEN: '', NEXT_PUBLIC_SENTRY_DSN: '',
        NEXT_PUBLIC_SUPABASE_URL: api.origin, NEXT_PUBLIC_SUPABASE_ANON_KEY: fixture.anonKey },
    });
    const [code] = await once(build, 'exit');
    assert.equal(code, 0, surface + ' production export');
  }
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

// Diagnostic-only experiment: one newly placed synthetic checkout, no order actions.
// Same export and disposable backing data; fresh HTTP processes/ports and browser
// contexts make dashboard language independent of customer fixture and start order.
async function observeMatchedTicket(browser, origin, row, surface, locale, sequence, position) {
  const id = row.browserCheckoutOrderId;
  const { ctx, page } = await openBoard(browser, origin, surface === 'merchant' ? 'cook' : 'ops', locale);
  const reads = [];
  const listener = response => {
    if (reads.length >= 12 || response.request().method() !== 'GET' ||
        response.url().split('?')[0] !== api.origin + '/rest/v1/orders') return;
    reads.push((async () => {
      const data = await response.json().catch(() => null);
      const actual = Array.isArray(data) ? data.find(item => item?.id === id) : null;
      return { status: response.status(), targetPresent: Array.isArray(data) ? !!actual : null,
        orderStatus: actual?.status ?? null,
        expectedTextInRow: surface === 'merchant'
          ? (Array.isArray(actual?.items) ? actual.items.some(item => item?.name === 'Handoff meal') : null)
          : (actual ? actual.restaurant_name === 'Handoff Kitchen' : null) };
    })());
  };
  page.on('response', listener);
  const ticket = surface === 'merchant' ? page.locator('#order-' + id)
    : page.locator('.dispatch-board article').filter({ has: page.getByText(row.shortCode, { exact: true }) }).last();
  const text = ticket.getByText(surface === 'merchant' ? 'Handoff meal' : 'Handoff Kitchen', { exact: true }).first();
  const board = page.locator(surface === 'merchant' ? '.merchant-queue' : '.dispatch-board');
  const started = performance.now();
  let failure = null;
  try {
    await page.goto(origin + '/#order-' + id, { waitUntil: 'domcontentloaded' });
    await text.waitFor();
    await page.waitForFunction(orderId => document.activeElement?.id === 'order-' + orderId, id);
    assert.equal(await (surface === 'merchant' ? ticket : board).getAttribute('dir'), locale === 'ar' ? 'rtl' : 'ltr');
  } catch (error) {
    failure = error.name;
    await page.screenshot({ path: join(output, ['matched-board', sequence, surface, locale].join('-') + '.png'), timeout: 5000 }).catch(() => null);
  } finally {
    page.off('response', listener);
  }
  const observed = { sequence, position, surface, locale, orderId: id, failure,
    elapsedMs: Math.round(performance.now() - started),
    boardVisible: await board.isVisible().catch(() => null),
    ticketVisible: await ticket.isVisible().catch(() => null),
    expectedTextVisible: await text.isVisible().catch(() => null),
    orderReads: await Promise.race([Promise.all(reads), delay(2000, null)]),
  };
  await ctx.close();
  return observed;
}

async function checkOrder(browser, sites, row) {
  const { browserCheckoutOrderId: id, customerLocale: locale } = row;
  assert.match(id, /^[0-9a-f-]{36}$/);
  const arabic = locale === 'ar';
  const merchant = await openBoard(browser, sites.merchant.origin, 'cook', locale);
  const ops = await openBoard(browser, sites.ops.origin, 'ops', locale);
  const ticket = merchant.page.locator('#order-' + id);
  const dish = ticket.getByText('Handoff meal', { exact: true }).first();
  const board = ops.page.locator('.dispatch-board');
  assert.ok(row.shortCode, 'Merchant and dispatch must observe the same browser order');
  const opsTicket = board.locator('article').filter({ has: ops.page.getByText(row.shortCode, { exact: true }) }).last();
  const queueReads = [];
  const queueListener = response => {
    if (response.request().method() !== 'GET' || response.url().split('?')[0] !== api.origin + '/rest/v1/orders') return;
    if (queueReads.length >= 12) return;
    queueReads.push((async () => {
      const result = { httpStatus: response.status() };
      const data = await response.json().catch(() => null);
      if (!Array.isArray(data)) return result;
      const order = data.find(entry => entry.id === id);
      return { ...result, targetPresent: !!order, targetStatus: order?.status ?? null,
        itemCount: Array.isArray(order?.items) ? order.items.length : null,
        expectedNamePresent: Array.isArray(order?.items) ? order.items.some(item => item.name === 'Handoff meal') : null };
    })());
  };
  merchant.page.on('response', queueListener);
  try {
    await Promise.all([
      [merchant.page, sites.merchant.origin, 'merchant', dish],
      [ops.page, sites.ops.origin, 'dispatch', opsTicket.getByText('Handoff Kitchen', { exact: true })],
    ].map(async ([page, origin, surface, target]) => {
      const start = performance.now();
      await page.goto(origin + '/#order-' + id, { waitUntil: 'domcontentloaded' });
      await target.waitFor();
      await page.waitForFunction(orderId => document.activeElement?.id === 'order-' + orderId, id);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
        'Desktop ' + surface + ' must fit the viewport');
      responseTimes.push({ locale, surface, viewport: desktopViewport, metric: 'navigation_to_visible_order_ms', ms: Math.round(performance.now() - start) });
    }));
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
  } catch (error) {
    // Preserve only bounded, synthetic diagnostic evidence; never log full response bodies or session settings.
    const observe = async locator => ({
      count: await locator.count().catch(() => null),
      visible: await locator.isVisible().catch(() => null),
    });
    const diagnostics = await Promise.allSettled([
      (async () => {
        const snapshot = {
          locale, orderId: id, merchantQueueReads: await Promise.race([Promise.all(queueReads), delay(2000, null)]),
          merchantQueue: await observe(merchant.page.locator('.merchant-queue')),
          merchantTicket: await observe(ticket),
          merchantDish: await observe(dish),
          dispatchTicket: await observe(opsTicket),
        };
        writeFileSync(join(output, 'dashboard-failure-' + locale + '.json'), JSON.stringify(snapshot, null, 2));
      })(),
      merchant.page.screenshot({ path: join(output, 'merchant-' + locale + '-failure.png'), timeout: 5000 }),
    ]);
    if (diagnostics.some(result => result.status === 'rejected')) console.warn('Some dashboard diagnostics could not be captured');
    throw error;
  } finally {
    merchant.page.off('response', queueListener);
    await Promise.all([merchant.ctx.close(), ops.ctx.close()]);
  }
}

const browser = await chromium.launch({ headless: true });
const phoneBrowser = await chromium.launch({ headless: true, args: ['--blink-settings=minimumFontSize=24,minimumLogicalFontSize=24'] });
const sites = {};
try {
  sites.merchant = await startDashboard('merchant-web', 3187);
  sites.ops = await startDashboard('admin-web', 3188);
  const failures = [];
  const readyOrders = [];
  const matched = [];
  const sameCheckout = orders.find(order => order.customerLocale === 'ar');
  assert.ok(sameCheckout?.shortCode, 'Expected newly placed, synthetic Arabic checkout for both locale orders');
  assert.match(sameCheckout.browserCheckoutOrderId, /^[0-9a-f-]{36}$/);
  const reverse = {};
  try {
    // Reverse on new origins and fresh HTTP processes, not a warm page.
    reverse.merchant = await startDashboard('merchant-web', 3191, false);
    reverse.ops = await startDashboard('admin-web', 3192, false);
    for (const [sequence, group, order] of [['ar-first', sites, ['ar', 'en']], ['en-first', reverse, ['en', 'ar']]]) {
      for (const [index, locale] of order.entries()) {
        const captures = await Promise.allSettled([
          observeMatchedTicket(browser, group.merchant.origin, sameCheckout, 'merchant', locale, sequence, index + 1),
          observeMatchedTicket(browser, group.ops.origin, sameCheckout, 'dispatch', locale, sequence, index + 1),
        ]);
        for (const [at, result] of captures.entries()) {
          const report = result.status === 'fulfilled' ? result.value
            : { sequence, position: index + 1, surface: at === 0 ? 'merchant' : 'dispatch', locale,
              orderId: sameCheckout.browserCheckoutOrderId, failure: result.reason?.name || 'Error' };
          matched.push(report);
          if (report.failure) failures.push(new Error(['Matched, read-only ticket check', sequence, report.surface, locale, report.failure].join(' · ')));
        }
      }
    }
  } catch (error) {
    failures.push(error);
  } finally {
    reverse.ops?.stop();
    reverse.merchant?.stop();
    writeFileSync(join(output, 'matched-board-locale-order.json'), JSON.stringify(matched, null, 2));
    console.log('Matched checks: ' + matched.map(x => [x.sequence, x.surface, x.locale, x.failure || 'PASS'].join(':')).join(' '));
  }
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
  writeFileSync(join(output, 'dashboard-evidence.json'), JSON.stringify({ checked, responseTimes, timingScope: {
    build: 'Next.js production static export using npm run build:export',
    serving: 'Directory indexes on loopback HTTP with trailing-slash routes',
    backend: 'Disposable loopback Supabase', samplesPerLocaleAndViewport: 1,
    browser: 'Fresh authenticated Chromium context per dashboard, locale and viewport, with HTTP cache disabled by Playwright routing',
  } }, null, 2));
}
