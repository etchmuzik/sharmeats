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
      report.stage = 'inspect matching orders';
      const [opened] = await Promise.all([
        page.waitForResponse(r => r.url() === api.origin + '/rest/v1/rpc/ops_scorecard_orders' && r.request().method()==='POST'),
        row.locator('td').first().getByRole('button').click(),
      ]);
      assert.ok(opened.ok());
      const filter = opened.request().postDataJSON();
      assert.equal(filter.p_days,7);
      assert.equal(filter.p_metric,'all');
      const [order] = await opened.json();
      assert.ok(order?.code);
      const dialog = page.getByRole('dialog');
      await dialog.getByText(order.code,{exact:true}).first().waitFor();
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth+1));
      await dialog.locator('header button').click();

      report.stage = 'check attention, search and handover';
      await page.goto(origin + '/');
      const tools = page.locator('.shift-tools');
      await tools.locator('.shift-lanes').waitFor();
      assert.equal(await tools.locator('.shift-lanes > *').count(),5);
      assert.ok(await tools.evaluate(el => el.scrollWidth <= el.clientWidth+1));
      await tools.locator('.shift-bar button').first().click();
      await dialog.getByRole('searchbox').fill(order.code);
      const hit = dialog.locator('article').filter({has:page.getByText(order.code,{exact:true})}).first();
      await hit.getByRole('button',{name:ar?'تسليم للوردية':'Hand over',exact:true}).click();
      const reminder = 'QA follow up ' + locale;
      await dialog.locator('textarea').fill(reminder);
      await dialog.locator('.shift-primary').click();
      const saved = dialog.locator('article').filter({hasText:reminder});
      await saved.waitFor();
      await saved.getByRole('button',{name:ar?'تعديل أو إكمال':'Edit or complete'}).click();
      page.once('dialog', prompt => prompt.accept());
      await dialog.getByRole('button',{name:ar?'إكمال المهمة':'Complete task'}).click();
      await dialog.getByText(ar?'اكتملت المتابعة دون تغيير السجل الأصلي.':'Follow-up completed. The original record is unchanged.',{exact:true}).waitFor();
      assert.equal(await saved.count(),0);
      await dialog.locator('header button').click();
      await page.screenshot({path:join(output,'shift-phone-'+locale+'.png')});
      Object.assign(report, { stage: 'passed', shiftHandover:true, selectedDays: 7, restaurants: rows.length, sampleOrders: rows[0].orders, recoveredWithMfaSession: true });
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
