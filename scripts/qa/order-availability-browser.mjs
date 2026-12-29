import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signedApi } from './order-decision-browser.mjs';
import { openPreservedReceipt } from './customer-preserved-receipt.mjs';

export async function verifyCheckoutAvailability({ page, metro, fixture, locale, receiptId, key, basket, output }) {
  const api = new URL(fixture.url);
  assert.ok(api.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(api.hostname) && api.port === '54321');
  assert.ok(['ar', 'en'].includes(locale) && key && receiptId && basket?.lines?.length);
  const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
  const restaurant = { p_restaurant_id: basket.restaurantId };
  const manager = await signedApi(fixture, fixture.users.cook);
  const original = await manager('rpc/get_restaurant_service_settings', restaurant);
  // Always put a candidate arrival one minute after reopening. Its kitchen would have to start during the pause.
  const halfHour = 30 * 60_000;
  const impossibleArrival = (Math.floor(Date.now() / halfHour) + 2) * halfHour;
  const pauseUntil = new Date(impossibleArrival - 60_000).toISOString();
  const paused = await manager('rpc/set_restaurant_service_settings', {
    ...restaurant, p_weekly_hours: original.weekly_hours, p_paused_until: pauseUntil, p_expected_revision: original.revision,
  });
  const slotsUrl = api.origin + '/rest/v1/rpc/get_checkout_delivery_slots';
  const hoursUrl = api.origin + '/rest/v1/rpc/get_restaurant_availability';
  const placeUrl = api.origin + '/rest/v1/rpc/place_order';
  let newPlacementCalls = 0;
  const onRequest = request => { if (request.url() === placeUrl && request.method() === 'POST') newPlacementCalls++; };
  const unavailable = route => route.abort('internetdisconnected');
  page.on('request', onRequest);
  try {
    // Resume an older client's persisted checkout, which has no payload fingerprint.
    await page.evaluate(({ basket, key }) => {
      localStorage.setItem('@sharmeats:cart:v1', JSON.stringify({ ...basket, checkoutKey: key, checkoutSnapshot: null }));
    }, { basket, key });
    const [slotResponse] = await Promise.all([
      page.waitForResponse(r => r.url() === slotsUrl && r.request().method() === 'POST'),
      page.goto(metro.url + '/checkout', { waitUntil: 'domcontentloaded' }),
    ]);
    assert.equal(slotResponse.status(), 200);
    const rows = await slotResponse.json();
    assert.equal(rows.length, 8);
    const chosenAddress = await page.evaluate(() => JSON.parse(localStorage.getItem('@sharmeats:session:v1')).selectedAddressId);
    assert.equal(slotResponse.request().postDataJSON().p_address_id, chosenAddress);
    const closed = rows.filter(slot => !slot.available), open = rows.filter(slot => slot.available);
    assert.ok(closed.some(slot => Date.parse(slot.delivery_at) === impossibleArrival), 'An arrival one minute after reopening leaves no time to prepare');
    for (const slot of open) {
      assert.ok(Date.parse(slot.prep_start_at) >= Date.parse(pauseUntil));
      assert.ok(Date.parse(slot.prep_start_at) <= Date.parse(slot.pickup_at) && Date.parse(slot.pickup_at) <= Date.parse(slot.delivery_at));
    }
    assert.ok(closed.length > 0 && open.length > 0);
    await page.getByText(labels['restaurant.ordersPaused'], { exact: true }).waitFor();
    const place = page.getByTestId('checkout-place-order');
    assert.equal(await place.isDisabled(), true);
    const asap = page.getByRole('radio', { name: labels['checkout.timingAsap'], exact: true });
    assert.equal(await asap.isDisabled(), true);
    assert.equal(await asap.isChecked(), false);
    const chip = row => page.getByTestId('checkout-slot-' + Date.parse(row.delivery_at));
    for (const row of closed) assert.equal(await chip(row).count(), 0);
    for (const row of open) await chip(row).waitFor();
    const contact = page.getByRole('textbox', { name: labels['checkout.contactTitle'], exact: true });
    assert.equal(await contact.inputValue(), '+201000000000', 'Resume must prefill the hydrated signed-in contact');
    const selectedLabel = await chip(open[0]).getAttribute('aria-label');
    assert.ok(selectedLabel);
    await chip(open[0]).click();
    await page.getByTestId('checkout-delivery-preview').getByText(
      labels['checkout.selectedDeliveryTime'].replace('{time}', selectedLabel), { exact: true }).waitFor();
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="checkout-place-order"]');
      return button && !button.hasAttribute('disabled') && button.getAttribute('aria-disabled') !== 'true';
    });
    await page.screenshot({ path: join(output, 'available-delivery-times-' + locale + '.png') });
    await contact.fill('');
    assert.equal(await contact.inputValue(), '', 'Clearing a prefilled phone is an explicit edit');
    assert.equal(await place.isDisabled(), true);

    // Only the availability reader loses connectivity. Catalog data, quote and previous receipt remain intact.
    await page.route(hoursUrl, unavailable);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText(labels['restaurant.availabilityUnknown'], { exact: true }).waitFor();
    assert.equal(await place.isDisabled(), true);
    assert.equal(await page.getByTestId(/^checkout-slot-/).count(), 0);
    await page.unroute(hoursUrl, unavailable);
    await page.getByRole('alert').filter({ hasText: labels['restaurant.availabilityUnknown'] })
      .getByRole('button', { name: labels['common.retry'], exact: true }).click();
    await page.getByText(labels['restaurant.ordersPaused'], { exact: true }).waitFor();
    await page.screenshot({ path: join(output, 'paused-checkout-' + locale + '.png') });

    const [receiptRead] = await Promise.all([
      page.waitForResponse(resp => {
        const url = new URL(resp.url());
        return url.origin === api.origin && url.pathname === '/rest/v1/orders'
          && url.searchParams.get('idempotency_key') === 'eq.' + key && resp.request().method() === 'GET';
      }),
      page.getByRole('button', { name: labels['checkout.findReceipt'], exact: true }).click(),
    ]);
    assert.ok(receiptRead.ok());
    const ownReceipt = await receiptRead.json();
    assert.equal((Array.isArray(ownReceipt) ? ownReceipt[0] : ownReceipt).id, receiptId);
    await openPreservedReceipt(page, labels, basket);
    await page.waitForURL(url => url.pathname === '/order/' + receiptId);
    await page.getByTestId('order-tracking-screen').waitFor();
    assert.equal(newPlacementCalls, 0, 'Checking a previous order must only read the receipt');
    writeFileSync(join(output, 'checkout-hours-' + locale + '.json'), JSON.stringify({
      locale, receiptId, unavailableSlots: closed.length, availableSlots: open.length, nearOpeningRejected: true, recoveredDuringPause: true, newPlacementCalls,
    }, null, 2) + '\n');
  } finally {
    page.off('request', onRequest);
    await page.unroute(hoursUrl, unavailable);
    const restored = await manager('rpc/set_restaurant_service_settings', {
      ...restaurant, p_weekly_hours: original.weekly_hours, p_paused_until: original.paused_until, p_expected_revision: paused.revision,
    });
    assert.deepEqual(restored.weekly_hours, original.weekly_hours);
    assert.equal(restored.paused_until, original.paused_until);
  }
}

export async function verifySavedAddressRecovery({ page, metro, locale, output, basket }) {
  const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
  const sessionKey = '@sharmeats:session:v1';
  const missingId = '34db2a15-bb44-43ab-9158-c8a50aeb8440';
  const selectedAddressId = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).selectedAddressId, sessionKey);
  assert.ok(selectedAddressId);
  // Seed the returning customer's disk state before the new checkout boots.
  // The still-mounted receipt can otherwise persist its own active selection
  // between a localStorage write and the departure of that document.
  await page.addInitScript(({ sessionKey, basket, missingId }) => {
    const marker = 'qa-address-recovery-seeded';
    if (location.pathname !== '/checkout' || sessionStorage.getItem(marker)) return;
    const saved = JSON.parse(localStorage.getItem(sessionKey));
    localStorage.setItem('@sharmeats:cart:v1', JSON.stringify(basket));
    localStorage.setItem(sessionKey, JSON.stringify({ ...saved, selectedAddressId: missingId }));
    sessionStorage.setItem(marker, '1');
  }, { sessionKey, basket, missingId });
  // Block only the signed customer's address list, then let a genuine response
  // establish that their previous selection is absent even though another address exists.
  const addressList = url => url.pathname === '/rest/v1/addresses' && url.searchParams.get('select') === '*';
  await page.route(addressList, route => route.abort('internetdisconnected'));
  await page.goto(metro.url + '/checkout', { waitUntil: 'domcontentloaded' });
  const summary = page.getByTestId('checkout-delivery-address');
  await summary.getByText(labels['checkout.addressUnverified'], { exact: true }).waitFor();
  const submit = page.getByTestId('checkout-place-order');
  assert.ok(await submit.isDisabled());
  await page.unroute(addressList);
  const [reply] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'GET' && addressList(new URL(response.url()))),
    summary.getByRole('button', { name: labels['common.retry'], exact: true }).click(),
  ]);
  assert.ok(reply.ok());
  const addresses = await reply.json();
  assert.ok(addresses.some(row => row.id === selectedAddressId));
  assert.ok(addresses.every(row => row.id !== missingId));
  await summary.getByText(labels['error.addressNotFound'], { exact: true }).waitFor();
  assert.ok(await submit.isDisabled());
  assert.equal(await page.getByTestId('checkout-delivery-preview').count(), 0);
  await page.screenshot({ path: join(output, 'unavailable-saved-address-' + locale + '.png') });
  // A second outage in the normal picker must expose a recovery action.
  await page.route(addressList, route => route.abort('internetdisconnected'));
  await summary.getByRole('button', { name: labels['address.chooseAddress'], exact: true }).click();
  const pickerError = page.getByTestId('address-picker-read-error');
  await pickerError.getByText(labels['checkout.addressUnverified'], { exact: true }).waitFor();
  assert.ok(await page.getByTestId('address-picker-use-this').isDisabled());
  assert.equal(await page.getByText(labels['address.empty'], { exact: true }).count(), 0);
  await page.unroute(addressList);
  await pickerError.getByRole('button', { name: labels['common.retry'], exact: true }).click();
  await pickerError.waitFor({ state: 'detached' });
  await page.getByTestId('address-kind-' + (locale === 'ar' ? 'street' : 'hotel')).click();
  assert.ok(await page.getByTestId('address-picker-use-this').isDisabled());
  await page.getByTestId('address-option-' + selectedAddressId).click();
  await page.getByTestId('address-picker-use-this').click();
  await page.waitForURL(url => url.pathname === '/checkout');
  await page.getByTestId('checkout-delivery-preview').waitFor();
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-testid="checkout-place-order"]');
    return button && !button.hasAttribute('disabled') && button.getAttribute('aria-disabled') !== 'true';
  });
}
