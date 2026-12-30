import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signedApi } from './order-decision-browser.mjs';
import { verifyPortionReceipt, verifyPortionRequest, verifyPortionRows } from './order-portion-distribution.mjs';

// Keep the request intercepted until the server change or lost reply has been
// observed. Propagate fixture failures to the test rather than the browser callback.
async function interceptSubmission(page, url, button, run) {
  let timer;
  let finish;
  let fail;
  const result = new Promise((resolve, reject) => {
    finish = resolve;
    fail = reject;
    timer = setTimeout(() => reject(new Error('Checkout did not complete the selected request')), 35_000);
  });
  const intercept = async route => {
    try { finish(await run(route)); }
    catch (error) {
      await route.abort().catch(() => {});
      fail(error);
    }
  };
  await page.route(url, intercept);
  try {
    const [value] = await Promise.all([result, button.click()]);
    return value;
  } finally {
    clearTimeout(timer);
    await page.unroute(url, intercept);
  }
}

export async function verifyChangedDeliveryWindow({ page, metro, fixture, locale, output, receiptId, basket }) {
  const api = new URL(fixture.url);
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
  const [buyer, manager, ops] = await Promise.all([fixture.users['customer_' + locale], fixture.users.cook, fixture.users.ops]
    .map(account => signedApi(fixture, account)));
  const venue = { p_restaurant_id: basket.restaurantId };
  const original = await manager('rpc/get_restaurant_service_settings', venue);
  const slotsUrl = api.origin + '/rest/v1/rpc/get_checkout_delivery_slots';
  const placeUrl = api.origin + '/rest/v1/rpc/place_order';
  const postTo = url => response => response.url() === url && response.request().method() === 'POST';
  const slot = row => page.getByTestId('checkout-slot-' + Date.parse(row.delivery_at));
  const summaryLines = page.getByTestId('checkout-cart-summary').getByTestId(/^checkout-line-/);
  const note = locale === 'ar' ? 'الصوص لوحده' : 'Sauce on the side';
  const instructions = (locale === 'ar' ? 'بدون: Onion' : 'No: Onion') + '\n' + note;
  const report = { locale, stage: 'read delivery windows', placementRequests: 0, orderWrites: 0 };
  const ordersFor = (key, select) => buyer('orders?' + new URLSearchParams({ idempotency_key: 'eq.' + key, select }));
  const countPost = request => { if (request.url() === placeUrl && request.method() === 'POST') report.placementRequests++; };
  page.on('request', countPost);
  let pauseRevision = null;
  let created = null;
  try {
    await page.goto(metro.url + '/order/' + receiptId, { waitUntil: 'domcontentloaded' });
    await page.getByTestId('order-tracking-screen').waitFor();
    // Start a different, unsubmitted basket with the same verified meal customizations.
    await page.evaluate(basket => {
      localStorage.setItem('@sharmeats:cart:v1', JSON.stringify({ ...basket, checkoutKey: null }));
    }, basket);
    const [firstRead] = await Promise.all([page.waitForResponse(postTo(slotsUrl)),
      page.goto(metro.url + '/checkout', { waitUntil: 'domcontentloaded' })]);
    assert.ok(firstRead.ok());
    const addressId = firstRead.request().postDataJSON().p_address_id;
    const choices = (await firstRead.json()).filter(row => row.available && Date.parse(row.prep_start_at) > Date.now() + 120_000);
    assert.ok(choices.length >= 2);
    const [initial, next] = choices;
    const pauseUntil = new Date((Date.parse(initial.prep_start_at) + Date.parse(next.prep_start_at)) / 2).toISOString();
    const submit = page.getByTestId('checkout-place-order');
    await slot(initial).click();
    await verifyPortionRows(summaryLines, note, true);
    report.stage = 'server rejects the now-closed preparation window';
    // Change the real kitchen calendar after the browser chooses a slot. Submit
    // the unchanged signed request to the server even if the periodic read is due.
    const [denied, checked] = await Promise.all([page.waitForResponse(postTo(placeUrl)),
      page.waitForResponse(async response => postTo(slotsUrl)(response) && response.ok() &&
        (await response.json()).some(row => Date.parse(row.delivery_at) === Date.parse(initial.delivery_at) && row.reason === 'paused')),
      interceptSubmission(page, placeUrl, submit, async route => {
        const paused = await manager('rpc/set_restaurant_service_settings', {
          ...venue, p_weekly_hours: original.weekly_hours, p_paused_until: pauseUntil, p_expected_revision: original.revision,
        });
        pauseRevision = paused.revision;
        await route.continue();
      })]);
    assert.equal(denied.status(), 400);
    assert.match((await denied.json()).message, /SCHEDULED_SLOT_UNAVAILABLE/);
    const attempted = denied.request().postDataJSON();
    assert.equal(Date.parse(attempted.p_scheduled_for), Date.parse(initial.delivery_at));
    assert.equal(attempted.p_address_id, addressId);
    verifyPortionRequest(attempted.p_cart, instructions);
    assert.deepEqual(await ordersFor(attempted.p_idempotency_key, 'id'), []);
    const replacement = (await checked.json()).find(row => Date.parse(row.delivery_at) === Date.parse(next.delivery_at));
    assert.equal(replacement?.available, true);
    await page.getByTestId('checkout-timing-recovery').getByText(labels['checkout.slotUnavailable'], { exact: true }).waitFor();
    await slot(initial).waitFor({ state: 'detached' });
    assert.ok(await submit.isDisabled());
    await verifyPortionRows(summaryLines, note, true);
    await page.screenshot({ path: join(output, 'changed-delivery-window-' + locale + '.png') });
    report.stage = 'buyer selects an alternative and loses the committed reply';
    await slot(replacement).click();
    const label = await slot(replacement).getAttribute('aria-label');
    await page.getByTestId('checkout-delivery-preview').getByText(labels['checkout.selectedDeliveryTime'].replace('{time}', label), { exact: true }).waitFor();
    // A definitive business rejection retires the original attempt. The next
    // placement has its own key, which must survive an ambiguous response.
    let replacementKey;
    const [recovered] = await Promise.all([page.waitForResponse(response => {
      const url = new URL(response.url());
      return !!replacementKey && response.request().method() === 'GET' && url.origin === api.origin
        && url.pathname === '/rest/v1/orders' && url.searchParams.get('idempotency_key') === 'eq.' + replacementKey;
    }), interceptSubmission(page, placeUrl, submit, async route => {
      const body = route.request().postDataJSON();
      replacementKey = body.p_idempotency_key;
      assert.match(replacementKey, /^[0-9a-f-]{36}$/i);
      assert.notEqual(replacementKey, attempted.p_idempotency_key);
      assert.equal(body.p_address_id, addressId);
      assert.equal(Date.parse(body.p_scheduled_for), Date.parse(replacement.delivery_at));
      verifyPortionRequest(body.p_cart, instructions);
      const committed = await route.fetch();
      assert.ok(committed.ok(), 'Selected alternate time must be accepted');
      const [placed] = await committed.json();
      created = placed.id;
      report.orderWrites++;
      await route.abort('connectionreset');
    })]);
    assert.ok(recovered.ok() && created);
    const receipt = await recovered.json();
    assert.equal((Array.isArray(receipt) ? receipt[0] : receipt)?.id, created);
    await page.waitForURL(url => url.pathname === '/order/' + created);
    const tracking = page.getByTestId('order-tracking-screen');
    await verifyPortionRows(tracking.getByTestId(/^receipt-line-/), note, true);
    assert.deepEqual(await ordersFor(attempted.p_idempotency_key, 'id'), [], 'Rejected window must still have no order');
    const saved = await ordersFor(replacementKey, 'id,address_id,scheduled_for,eta_at,items,subtotal_egp,delivery_fee_egp,tax_egp,service_fee_egp,small_order_fee_egp,tip_egp,discount_egp,total_egp');
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, created);
    assert.equal(saved[0].address_id, addressId);
    for (const field of ['scheduled_for', 'eta_at']) assert.equal(Date.parse(saved[0][field]), Date.parse(replacement.delivery_at));
    verifyPortionReceipt(saved[0], instructions);
    assert.equal(report.placementRequests, 2, 'One rejected request and one accepted request, with read-only recovery');
    Object.assign(report, { stage: 'passed', orderId: created, rejectedTime: initial.delivery_at,
      chosenTime: saved[0].scheduled_for, totalEgp: saved[0].total_egp, rejectedOrders: 0, committedOrders: saved.length });
  } finally {
    page.off('request', countPost);
    writeFileSync(join(output, 'changed-delivery-window-' + locale + '.json'), JSON.stringify(report, null, 2));
    try {
      if (pauseRevision !== null) {
        const restored = await manager('rpc/set_restaurant_service_settings', {
          ...venue, p_weekly_hours: original.weekly_hours, p_paused_until: original.paused_until, p_expected_revision: pauseRevision,
        });
        assert.deepEqual(restored.weekly_hours, original.weekly_hours);
        assert.equal(restored.paused_until, original.paused_until);
      }
    } finally {
      if (created) await ops('rpc/advance_order_status', { p_order_id: created, p_new_status: 'cancelled', p_note: 'Staging calendar test finished' });
    }
  }
}
