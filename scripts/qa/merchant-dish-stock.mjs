import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';

export async function verifyMerchantDishStock({ browser, origin, openBoard, api, fixture, output }) {
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const samples = [];
  for (const locale of ['ar', 'en']) {
    const ar = locale === 'ar';
    const t = (en, arabic) => ar ? arabic : en;
    const dish = 'Timer dish ' + locale.toUpperCase();
    const itemId = 'e2e10000-0000-4000-8000-000000000' + (ar ? '402' : '401');
    const { page, ctx } = await openBoard(browser, origin, 'cook', locale, { width: 390, height: 844 });
    const seen = [];
    try {
      await page.goto(origin + '/menu/');
      const panel = page.locator('details').filter({ has: page.locator('summary[aria-label*="' + dish + '"]') });
      const summary = panel.locator('summary');
      const available = t('In stock', 'متوفر');
      const out = t('Sold out', 'غير متوفر');
      const state = name => page.waitForFunction(({ dish, name }) => {
        const summary = [...document.querySelectorAll('summary')].find(s => s.getAttribute('aria-label')?.includes(dish));
        return summary?.getAttribute('aria-label')?.endsWith(' · ' + name);
      }, { dish, name }, { timeout: 95_000 });
      await state(available);
      await summary.click();
      const stockRpc = api.origin + '/rest/v1/rpc/merchant_set_menu_item_available';
      page.on('request', r => { if (r.method() === 'POST' && r.url() === stockRpc) seen.push(r.postDataJSON()); });
      let intercepted = false;
      await page.route(stockRpc, async route => {
        if (intercepted || route.request().method() !== 'POST') return route.continue();
        const reply = await route.fetch();
        assert.ok(reply.ok(), 'Signed kitchen update must commit');
        intercepted = true;
        return route.abort('failed');
      });
      const duration = ar ? 30 : 1;
      await panel.getByRole('spinbutton').fill(String(duration));
      await panel.getByRole('button', { name: t('Set restock timer', 'ضبط مؤقت التوفر'), exact: true }).click();
      await state(out);
      const deadline = await panel.locator('time').getAttribute('datetime');
      assert.ok(Number.isFinite(Date.parse(deadline)));
      assert.ok(intercepted);
      assert.deepEqual(seen, [{ p_item_id: itemId, p_available: false, p_duration_minutes: duration }]);
      async function publicDish() {
        const url = new URL('/rest/v1/menu_items', api);
        url.search = new URLSearchParams({ id: 'eq.' + itemId, select: 'id,is_available:item_in_stock' }).toString();
        const r = await fetch(url, { headers: { apikey: fixture.anonKey, Authorization: 'Bearer ' + fixture.anonKey } });
        assert.ok(r.ok);
        const [current] = await r.json();
        if (current) assert.equal(current.id, itemId);
        return current ?? null;
      }
      assert.equal(await publicDish(), null, 'Customers cannot order the sold-out dish');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Dish stock panel fits 390 px with large text');
      await panel.screenshot({ path: join(output, 'merchant-timed-dish-' + locale + '.png') });
      if (ar) {
        await panel.getByRole('button', { name: 'إبقاء الصنف غير متوفر حتى أفعّله' }).click();
        await panel.locator('time').waitFor({ state: 'detached' });
        assert.equal(await publicDish(), null, 'An indefinite hold keeps the dish out of the public catalog');
        await panel.getByRole('button', { name: 'إتاحة الصنف الآن' }).click();
      }
      // The one-minute English timer expires without any further interactions.
      await state(available);
      assert.equal((await publicDish())?.is_available, true);
      assert.equal(seen.length, ar ? 3 : 1);
      samples.push({ locale, dish, committedWithoutReply: true, minutes: duration, deadline, writes: seen.length,
        recovery: ar ? 'manual hold followed by explicit restock' : 'server expiry and automatic board refresh' });
    } finally { await ctx.close(); }
  }
  writeFileSync(join(output, 'merchant-dish-stock.json'), JSON.stringify(samples, null, 2));
}
