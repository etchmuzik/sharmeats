import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function verifyMerchantHours({ browser, origin, openBoard, api, fixture, output }) {
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const restaurantId = 'e2e10000-0000-4000-8000-000000000001';
  const evidence = [];
  async function publicStatus(expected) {
    const response = await fetch(api.origin + '/rest/v1/rpc/get_restaurant_availability', {
      method: 'POST', headers: { apikey: fixture.anonKey, Authorization: 'Bearer ' + fixture.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_restaurant_ids: [restaurantId] }),
    });
    assert.ok(response.ok, 'Public availability request');
    const [row] = await response.json();
    assert.equal(row.restaurant_id, restaurantId);
    assert.equal(row.reason, expected);
    return row;
  }

  for (const locale of ['en', 'ar']) {
    const ar = locale === 'ar';
    const t = (en, arabic) => ar ? arabic : en;
    const { page, ctx } = await openBoard(browser, origin, 'cook', locale, { width: 390, height: 844 });
    try {
      await page.goto(origin);
      const hours = page.locator('details.service-hours');
      const status = hours.locator('summary');
      await status.getByText(t('Accepting orders', 'يستقبل الطلبات'), { exact: true }).waitFor();
      await status.click();
      const schedule = hours.getByRole('checkbox', { name: t('Use weekly service hours', 'تفعيل مواعيد العمل الأسبوعية') });
      await schedule.waitFor();
      assert.equal(await schedule.isChecked(), false);
      const writes = [];
      const saveUrl = api.origin + '/rest/v1/rpc/set_restaurant_service_settings';
      page.on('request', request => {
        if (request.method() === 'POST' && request.url() === saveUrl) writes.push(request.postDataJSON());
      });
      let droppedReply = false;
      await page.route(saveUrl, async route => {
        if (droppedReply || route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        assert.ok(response.ok(), 'Manager pause committed before response loss');
        droppedReply = true;
        return route.abort('failed');
      });
      await hours.getByRole('button', { name: t('Pause 15 min', 'إيقاف ١٥ دقيقة'), exact: true }).click();
      await status.getByText(t('Temporarily paused', 'متوقف مؤقتًا'), { exact: true }).waitFor();
      await hours.getByText(t('Saved settings verified.', 'تم التحقق من الإعدادات المحفوظة.'), { exact: true }).waitFor();
      assert.ok(droppedReply);
      assert.equal(writes.length, 1, 'A committed pause with a lost response must be sent once');
      const paused = await publicStatus('paused');
      assert.ok(Date.parse(paused.paused_until) > Date.parse(paused.evaluated_at));
      await hours.getByRole('button', { name: t('End timed pause', 'إنهاء الإيقاف المؤقت') }).click();
      await status.getByText(t('Accepting orders', 'يستقبل الطلبات'), { exact: true }).waitFor();
      await publicStatus('open');
      await schedule.check();
      await hours.getByRole('button', { name: t('Save · closed all week', 'حفظ · مغلق طوال الأسبوع') }).click();
      await status.getByText(t('Outside service hours', 'خارج مواعيد العمل'), { exact: true }).waitFor();
      assert.equal((await publicStatus('outside_hours')).schedule_configured, true);

      // Start with a fresh client and verify that the kitchen closure survives reloading.
      await page.reload();
      await status.getByText(t('Outside service hours', 'خارج مواعيد العمل'), { exact: true }).waitFor();
      await status.click();
      await schedule.waitFor();
      assert.equal(await schedule.isChecked(), true);
      assert.equal(await hours.getAttribute('dir'), ar ? 'rtl' : 'ltr');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Large-text merchant hours must fit the phone');
      await hours.scrollIntoViewIfNeeded();
      await hours.screenshot({ path: join(output, 'merchant-service-hours-' + locale + '.png') });
      await schedule.uncheck();
      await hours.getByRole('button', { name: t('Save hours', 'حفظ المواعيد'), exact: true }).click();
      await status.getByText(t('Accepting orders', 'يستقبل الطلبات'), { exact: true }).waitFor();
      assert.equal((await publicStatus('open')).schedule_configured, false);
      assert.equal(writes.length, 4);
      assert.ok(writes.every(p => p.p_restaurant_id === restaurantId));
      evidence.push({ locale, lostReplyVerified: true, pauseWrites: 1, totalWrites: writes.length, publicStates: ['paused', 'open', 'outside_hours', 'open'] });
    } finally { await ctx.close(); }
  }
  writeFileSync(join(output, 'merchant-service-hours.json'), JSON.stringify(evidence, null, 2));
}
