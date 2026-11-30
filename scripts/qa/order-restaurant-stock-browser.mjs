import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function verifyRestaurantStock({ page, metro, api, locale, output }) {
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  const ar = locale === 'ar';
  const name = 'Timer dish ' + locale.toUpperCase();
  const extra = 'Timer extra ' + locale.toUpperCase();
  const item = 'e2e10000-0000-4000-8000-00000000040' + (ar ? '2' : '1');
  const option = 'e2e10000-0000-4000-8000-00000000042' + (ar ? '2' : '1');
  const button = label => page.getByRole('button', { name: label, exact: true });
  const toggle = (label, available) => page.getByLabel(label + ' ' + (available
    ? ar ? 'متوفر' : 'Available' : ar ? 'غير متوفر' : 'Out of stock'), { exact: true });
  const timerFor = label => button((ar ? 'مؤقت توفر ' : 'Restock timer for ') + label);
  const duration = page.getByLabel(ar ? 'مدة عدم التوفر (دقائق)' : 'Sold out for (minutes)', { exact: true });
  const dishRpc = api.origin + '/rest/v1/rpc/merchant_set_menu_item_available';
  const optionRpc = api.origin + '/rest/v1/rpc/merchant_set_modifier_option_available';
  const readItem = () => page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === 'GET' && response.ok() && url.origin === api.origin
      && url.pathname === '/rest/v1/menu_items' && url.searchParams.get('id') === 'eq.' + item;
  }).then(response => response.json());
  const waitWrite = (url, expected) => page.waitForResponse(response => response.request().method() === 'POST'
    && response.url() === url).then(response => {
      assert.ok(response.ok(), 'Signed kitchen stock update returned ' + response.status());
      assert.deepEqual(response.request().postDataJSON(), expected);
    });
  const readOptions = () => page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.ok() && url.origin === api.origin && url.pathname === '/rest/v1/modifiers'
      && url.searchParams.get('item_id') === 'eq.' + item;
  }).then(async response => {
    const groups = await response.json();
    const selected = groups.flatMap(group => group.modifier_options).find(row => row.id === option);
    assert.ok(selected, 'Scoped option readback');
    return selected;
  });
  const editTimer = async (label, mins) => {
    await timerFor(label).click();
    await duration.fill(mins);
  };
  const save = button(ar ? 'ضبط المؤقت' : 'Set timer');
  await page.goto(metro.url + '/menu', { waitUntil: 'domcontentloaded' });
  await page.getByRole('textbox', { name: ar ? 'البحث في العناصر…' : 'Search items…' }).fill(name);
  await toggle(name, true).waitFor();

  // The real kitchen commits its timed pause. Discard only the acknowledgement
  // to verify that the tablet recovers the server's deadline without replay.
  let commits = 0;
  await page.route(dishRpc, async route => {
    assert.deepEqual(route.request().postDataJSON(), { p_item_id: item, p_available: false, p_duration_minutes: 1 });
    const upstream = await route.fetch();
    assert.ok(upstream.ok());
    commits++;
    await route.abort('failed');
  }, { times: 1 });
  await editTimer(name, ar ? '١' : '1');
  const [paused] = await Promise.all([readItem(), save.click()]);
  assert.equal(commits, 1);
  assert.equal(paused.is_available, false);
  assert.ok(Number.isFinite(Date.parse(paused.restock_at)));
  await toggle(name, false).waitFor();
  await page.getByText(ar ? /يتوفر مرة أخرى في/ : /Available again at/).waitFor();
  await page.screenshot({ path: join(output, 'restaurant-dish-timer-' + locale + '.png') });
  if (ar) {
    // After a lost acknowledgement the timer stays expanded with its readback.
    const keep = button('إبقاء الصنف غير متوفر حتى أعيد تفعيله');
    const [held] = await Promise.all([readItem(), waitWrite(dishRpc, { p_item_id: item, p_available: false }), keep.click()]);
    assert.equal(held.is_available, false);
    assert.equal(held.restock_at, null);
    const [restored] = await Promise.all([readItem(), waitWrite(dishRpc, { p_item_id: item, p_available: true }), toggle(name, false).click()]);
    assert.equal(restored.is_available, true);
    assert.equal(restored.restock_at, null);
  } else {
    // Leave the normal tablet screen open through its actual server deadline.
    await toggle(name, true).waitFor({ timeout: 90_000 });
    const [held] = await Promise.all([readItem(), waitWrite(dishRpc, { p_item_id: item, p_available: false }), toggle(name, true).click()]);
    assert.equal(held.is_available, false);
    assert.equal(held.restock_at, null);
    const [restored] = await Promise.all([readItem(), waitWrite(dishRpc, { p_item_id: item, p_available: true }), toggle(name, false).click()]);
    assert.equal(restored.is_available, true);
    assert.equal(restored.restock_at, null);
  }
  await button((ar ? 'اختيارات ' : 'Choices for ') + name).click();
  await toggle(extra, true).waitFor();
  await editTimer(extra, ar ? '٣٠' : '30');
  const [optionPause] = await Promise.all([
    readOptions(), waitWrite(optionRpc, { p_option_id: option, p_available: false, p_duration_minutes: 30 }), save.click(),
  ]);
  assert.equal(optionPause.is_available, false);
  assert.ok(Number.isFinite(Date.parse(optionPause.restock_at)));
  await toggle(extra, false).waitFor();
  const [optionRestore] = await Promise.all([readOptions(),
    waitWrite(optionRpc, { p_option_id: option, p_available: true }), toggle(extra, false).click()]);
  assert.equal(optionRestore.is_available, true);
  assert.equal(optionRestore.restock_at, null);
  await toggle(extra, true).waitFor();
  writeFileSync(join(output, 'restaurant-dish-timer-' + locale + '.json'), JSON.stringify({
    locale, item, option, lostWriteAcknowledgementRecovered: true, timedDishCommits: commits,
    dishRestockAt: paused.restock_at, automaticDishRestockObserved: !ar, manualIndefiniteAndImmediateRestockObserved: ar,
    relativeAddonMinutes: 30, addonRestockAt: optionPause.restock_at, manualAddonRestoreObserved: true,
  }, null, 2));
  console.log('PASS kitchen stock timers', locale);
}
