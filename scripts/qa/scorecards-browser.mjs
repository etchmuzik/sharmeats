import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

export async function verifyScorecards({ browser, origin, fixture, output, session }) {
  const api = new URL(fixture.url);
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  assert.equal(session.user.id, fixture.users.support_admin.id);
  const url = api.origin + '/rest/v1/rpc/all_restaurant_scorecards';
  const results = [];
  const errors = [];
  for (const locale of ['en', 'ar']) {
    const ar = locale === 'ar';
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      serviceWorkers: 'block', locale: ar ? 'ar-EG' : 'en-GB', storageState: { cookies: [], origins: [{ origin, localStorage: [
        { name: 'sb-127-auth-token', value: JSON.stringify(session) }, { name: 'dispatch-language', value: locale },
      ] }] } });
    const report = { locale, stage: 'first report' };
    results.push(report);
    try {
      await ctx.route('**/*', route => {
        const target = new URL(route.request().url());
        return [origin, api.origin].includes(target.origin) || ['data:', 'blob:'].includes(target.protocol) ? route.continue() : route.abort();
      });
      const page = await ctx.newPage();
      const answer = days => page.waitForResponse(response => response.url() === url && response.request().method() === 'POST' &&
        response.request().postDataJSON().p_days === days);
      const [initial] = await Promise.all([answer(30), page.goto(origin + '/scorecards/', { waitUntil: 'domcontentloaded' })]);
      assert.ok(initial.ok());
      const [first] = await initial.json();
      assert.ok(first?.restaurant_name && first.orders > 0);
      const screen = page.locator('.scorecards-page');
      const table = screen.getByRole('table');
      await table.getByText(first.restaurant_name, { exact: true }).first().waitFor();
      assert.equal(await screen.getAttribute('dir'), ar ? 'rtl' : 'ltr');
      report.stage = 'failed period read';
      const abort = route => route.abort('internetdisconnected');
      await page.route(url, abort);
      const week = screen.getByRole('button', { name: ar ? '٧ أيام' : '7 days', exact: true });
      await week.click();
      await screen.getByText(ar ? /تعذّر تحديث هذا التقرير/ : /Could not refresh this report/).waitFor();
      assert.equal(await table.count(), 0, 'A previous period cannot appear under the new filter');
      assert.equal(await screen.getByText(ar ? /لا توجد طلبات للمطاعم/ : /No restaurant orders/).count(), 0);
      await page.unroute(url, abort);
      report.stage = 'refresh chosen period';
      const [refreshed] = await Promise.all([answer(7), screen.getByRole('button', { name: ar ? 'تحديث' : 'Refresh', exact: true }).click()]);
      assert.ok(refreshed.ok());
      const rows = await refreshed.json();
      assert.ok(rows.length);
      const row = table.locator('tbody tr').filter({ has: page.getByText(rows[0].restaurant_name, { exact: true }) }).first();
      await row.waitFor();
      assert.equal(await row.locator('td').first().locator('bdi').innerText(), new Intl.NumberFormat(ar ? 'ar-EG' : 'en-GB').format(rows[0].orders));
      assert.equal(await week.getAttribute('aria-pressed'), 'true');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
      await page.screenshot({ path: join(output, 'scorecards-phone-' + locale + '.png') });
      Object.assign(report, { stage: 'passed', selectedDays: 7, restaurants: rows.length, sampleOrders: rows[0].orders, recoveredWithMfaSession: true });
    } catch (error) { errors.push(new Error(locale + ' scorecards: ' + error.message)); }
    finally { await ctx.close(); }
  }
  writeFileSync(join(output, 'scorecards.json'), JSON.stringify(results, null, 2));
  if (errors.length) throw new AggregateError(errors, errors.map(error => error.message).join('\n'));
}

export async function verifyMerchantScorecards({ browser, origin, fixture, output, openBoard }) {
  const api = new URL(fixture.url);
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  const rpc = api.origin + '/rest/v1/rpc/restaurant_scorecard';
  const expectedVenue = 'e2e10000-0000-4000-8000-000000000001';
  const report = [];
  for (const locale of ['ar', 'en']) {
    const ar = locale === 'ar';
    const { ctx, page } = await openBoard(browser, origin, 'cook', locale, { width: 390, height: 844 });
    try {
      await page.route(rpc, route => route.abort('internetdisconnected'));
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      const card = page.getByTestId('merchant-scorecard');
      const retry = card.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry', exact: true });
      await retry.waitFor();
      assert.equal(await card.getAttribute('dir'), ar ? 'rtl' : 'ltr');
      await page.unroute(rpc);
      const [response] = await Promise.all([page.waitForResponse(r => r.url() === rpc && r.request().method() === 'POST'), retry.click()]);
      assert.ok(response.ok());
      assert.deepEqual(response.request().postDataJSON(), { p_restaurant_id: expectedVenue, p_days: 30 });
      const [saved] = await response.json();
      assert.ok(saved.restaurant_id === expectedVenue && saved.orders > 0);
      const count = card.locator('dl > div').filter({ has: page.getByText(ar ? 'الطلبات' : 'Orders', { exact: true }) }).locator('dd');
      await count.waitFor();
      assert.equal(await count.innerText(), new Intl.NumberFormat(ar ? 'ar-EG' : 'en-GB').format(saved.orders));
      await card.screenshot({ path: join(output, 'merchant-scorecard-' + locale + '.png') });
      report.push({ locale, orders: saved.orders, confirmedOwnVenue: true, retriedRead: true });
    } finally { await ctx.close(); }
  }
  writeFileSync(join(output, 'merchant-scorecards.json'), JSON.stringify(report, null, 2));
}
