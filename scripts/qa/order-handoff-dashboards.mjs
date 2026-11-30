// Check the same two browser-placed orders through both Next.js dashboards,
// using separate signed-in roles against the disposable Supabase API.
import assert from 'node:assert/strict';
import { verifyOperatorSupportRun } from './operator-support-browser.mjs';
import { spawn } from 'node:child_process';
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

async function startDashboard(surface, port) {
  const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--hostname', '127.0.0.1', '--port', String(port)], {
    cwd: join(root, surface), stdio: 'ignore', detached: true,
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1',
      NEXT_PUBLIC_SUPABASE_URL: api.origin, NEXT_PUBLIC_SUPABASE_ANON_KEY: fixture.anonKey },
  });
  const origin = 'http://127.0.0.1:' + port;
  const stop = () => { try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
  const deadline = Date.now() + 90000;
  while (child.exitCode === null && Date.now() < deadline) {
    if (await fetch(origin + '/favicon.ico', { signal: AbortSignal.timeout(2000) }).then(r => r.ok).catch(() => false)) {
      return { origin, stop };
    }
    await delay(400);
  }
  stop();
  throw new Error(surface + ' did not start');
}

async function openBoard(browser, origin, role, locale) {
  const account = fixture.users[role];
  const auth = await fetch(api.origin + '/auth/v1/token?grant_type=password', {
    method: 'POST', redirect: 'error', headers: { apikey: fixture.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  assert.equal(auth.status, 200, 'Dashboard fixture login');
  const session = await auth.json();
  assert.equal(session.user.id, account.id);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: locale === 'ar' ? 'ar-EG' : 'en-US',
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
    await Promise.all([merchant.page.goto(sites.merchant.origin), ops.page.goto(sites.ops.origin)]);
    const ticket = merchant.page.locator('#order-' + id);
    await ticket.getByText('Handoff meal', { exact: true }).waitFor();
    for (const text of ['Size: Large', 'Extras: Cheese', arabic ? 'الصوص لوحده' : 'Sauce on the side',
      arabic ? 'بدون: Onion' : 'No: Onion']) await ticket.getByText(text, { exact: false }).first().waitFor();
    const code = (await ticket.locator('.ticket-code').innerText()).trim();
    const board = ops.page.locator('.dispatch-board');
    const opsTicket = board.locator('article').filter({ has: ops.page.getByText(code, { exact: true }) }).last();
    await opsTicket.getByText('Handoff Kitchen', { exact: true }).waitFor();
    for (const view of [ticket, board]) assert.equal(await view.getAttribute('dir'), arabic ? 'rtl' : 'ltr');

    assert.equal(code, row.shortCode);
    assert.equal(row.restaurantAcceptance, 'restaurant queue UI');
    const prepare = ticket.getByRole('button', { name: arabic ? 'بدء التحضير' : 'Start preparing', exact: true });
    await prepare.waitFor();
    const [advance] = await Promise.all([
      merchant.page.waitForResponse(response => response.url() === api.origin + '/rest/v1/rpc/advance_order_status'
        && response.request().postDataJSON()?.p_order_id === id && response.request().postDataJSON()?.p_new_status === 'preparing'),
      prepare.click(),
    ]);
    assert.ok(advance.ok(), 'Merchant must be authorized to start preparation');
    await ticket.getByRole('button', { name: arabic ? 'الطلب جاهز' : 'Mark ready', exact: true }).waitFor();
    await opsTicket.getByText(arabic ? 'قيد التجهيز' : 'Preparing', { exact: true }).waitFor({ timeout: 90000 });
    for (const [name, view] of [['merchant', merchant.page], ['dispatch', ops.page]]) {
      await view.screenshot({ path: join(output, name + '-' + locale + '-handoff.png') });
    }
    const [ready] = await Promise.all([
      merchant.page.waitForResponse(response => response.url() === api.origin + '/rest/v1/rpc/advance_order_status'
        && response.request().postDataJSON()?.p_order_id === id && response.request().postDataJSON()?.p_new_status === 'ready'),
      ticket.getByRole('button', { name: arabic ? 'الطلب جاهز' : 'Mark ready', exact: true }).click(),
    ]);
    assert.ok(ready.ok(), 'Merchant must be authorized to mark this order ready');
    await merchant.page.locator('.lane-ready #order-' + id).waitFor();
    await opsTicket.getByText(arabic ? 'جاهز' : 'Ready', { exact: true }).waitFor({ timeout: 90000 });
    checked.push({ locale, orderId: id, shortCode: code, restaurantAcceptance: row.restaurantAcceptance,
      merchantActions: ['preparing', 'ready'], dispatchObserved: ['preparing', 'ready'] });
    console.log('PASS merchant and dispatch', locale);
  } finally { await Promise.all([merchant.ctx.close(), ops.ctx.close()]); }
}

const browser = await chromium.launch({ headless: true });
const sites = {};
try {
  sites.merchant = await startDashboard('merchant-web', 3187);
  sites.ops = await startDashboard('admin-web', 3188);
  const failures = [];
  for (const locale of ['ar', 'en']) {
    try {
      const row = orders.find(order => order.customerLocale === locale);
      assert.ok(row, 'No confirmed browser checkout for ' + locale);
      await checkOrder(browser, sites, row);
    } catch (error) { failures.push(error); }
  }
  try {
    checked.push(...await verifyOperatorSupportRun({ browser, origin: sites.ops.origin, fixture, output }));
  } catch (error) { failures.push(error); }
  if (failures.length) throw new AggregateError(failures, 'Dashboard acceptance failed');
} finally {
  sites.ops?.stop();
  sites.merchant?.stop();
  await browser.close();
  writeFileSync(join(output, 'dashboard-evidence.json'), JSON.stringify({ checked }, null, 2));
}
