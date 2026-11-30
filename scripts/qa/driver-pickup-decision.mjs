import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { signedApi } from './order-decision-browser.mjs';

const fixtureId = n => 'e2e10000-0000-4000-8000-' + String(n).padStart(12, '0');

async function goOnline(page, rider, driverId, ar) {
  const toggle = page.getByLabel(ar ? 'استقبال عروض التوصيل' : 'Receive delivery offers', { exact: true });
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), false, 'Each scenario starts with its own offline driver');
  await Promise.all([
    page.waitForEvent('dialog').then(async dialog => {
      const prompt = dialog.message();
      await dialog.accept();
      assert.ok(prompt.includes(ar ? 'أبقِ هذه الصفحة مفتوحة' : 'Keep this tab open'));
    }),
    toggle.click(),
  ]);
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const [driver] = await rider('drivers?' + new URLSearchParams({ id: 'eq.' + driverId, select: 'status,last_ping_at' }));
    if (driver?.status === 'online' && Date.now() - Date.parse(driver.last_ping_at) < 60_000) return;
    await delay(500);
  }
  throw new Error('Driver did not publish foreground availability');
}

export async function verifyDriverPickupDecision({ page, metro, fixture, locale, output }) {
  const ar = locale === 'ar';
  const [buyer, kitchen, rider, dispatch] = await Promise.all(['pickup_customer', 'cook', 'pickup_driver_' + locale, 'ops']
    .map(account => signedApi(fixture, fixture.users[account])));
  const [placed] = await buyer('rpc/place_order', {
    p_restaurant_id: fixtureId(1), p_address_id: fixtureId(436),
    p_cart: [{ item_id: fixtureId(21), quantity: 1 }], p_payment_method: 'cash_on_delivery',
    p_idempotency_key: randomUUID(), p_customer_phone: '+201000000000',
  });
  const id = placed.id;
  const readOrder = async () => (await buyer('orders?' + new URLSearchParams({
    id: 'eq.' + id, select: 'id,short_code,status,item_recovery_id,items',
  })))[0];
  const advance = (actor, status) => actor('rpc/advance_order_status', {
    p_order_id: id, p_new_status: status, p_note: null,
  });
  const driverId = fixtureId(ar ? 437 : 438);
  const report = { locale, orderId: id, driverId, stage: 'driver foreground availability' };
  const failures = [];
  try {
    await goOnline(page, rider, driverId, ar);
    report.foregroundAvailabilityVerified = true;
    report.stage = 'assign order to its authenticated driver';
    const [currentOffer] = await dispatch('order_assignments?' + new URLSearchParams({
      order_id: 'eq.' + id, status: 'in.(offered,accepted)', select: 'id,driver_id,status',
    }));
    if (currentOffer?.status === 'accepted') assert.equal(currentOffer.driver_id, driverId);
    const [offer] = await dispatch('rpc/dispatch_offer_driver_once', {
      p_request_id: randomUUID(), p_order_id: id, p_driver_id: driverId, p_previous_offer_id: currentOffer?.id ?? null,
    });
    await rider('rpc/driver_respond', { p_assignment_id: offer.assignment_id, p_accept: true });
    const [accepted] = await rider('order_assignments?' + new URLSearchParams({
      id: 'eq.' + offer.assignment_id, order_id: 'eq.' + id, status: 'eq.accepted', select: 'driver_id',
    }));
    assert.equal(accepted?.driver_id, driverId);
    report.assignmentId = offer.assignment_id;
    report.stage = 'hold visible on home and job';
    await advance(kitchen, 'accepted');
    const original = await readOrder();
    await page.goto(metro.url + '/home', { waitUntil: 'domcontentloaded' });
    const card = page.getByRole('button', { name: new RegExp(original.short_code) });
    await card.waitFor();
    const heldLabel = ar ? 'الاستلام متوقف مؤقتًا' : 'Pickup on hold';
    const visibleText = text => page.getByText(text, { exact: true }).filter({ visible: true });
    const held = visibleText(heldLabel);
    const pickup = page.getByRole('button', { name: ar ? 'تم الاستلام من المطعم' : 'Picked up from restaurant', exact: true });
    const navigate = page.getByRole('button', { name: ar ? 'الاتجاه إلى المطعم' : 'Navigate to restaurant', exact: true });
    const started = Date.now();
    const proposal = await kitchen('rpc/propose_order_item_recovery', {
      p_order_id: id, p_line_index: 0, p_expected_line: original.items[0],
      p_replacement_id: fixtureId(ar ? 23 : 22), p_previous_id: null,
    });
    assert.equal(proposal.status, 'pending');
    await card.getByText(heldLabel, { exact: true }).waitFor({ timeout: 60_000 });
    report.homeHoldObservedMs = Date.now() - started;
    await card.click();
    await page.waitForURL(url => url.pathname === '/job/' + id);
    await held.waitFor();
    await visibleText(original.items[0].name).waitFor();
    assert.equal(await pickup.count(), 0);
    assert.equal(await navigate.count(), 0);
    await page.screenshot({ path: join(output, 'driver-held-bag-' + locale + '.png') });
    report.stage = 'decision committed during a driver read outage';

    const jobQuery = url => url.origin === new URL(fixture.url).origin && url.pathname === '/rest/v1/order_assignments'
      && url.searchParams.get('order_id') === 'eq.' + id;
    report.interruptedJobReads = 0;
    const offline = route => {
      report.interruptedJobReads++;
      return route.abort('internetdisconnected');
    };
    await page.route(jobQuery, offline);
    let outcome;
    try {
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry', exact: true }).waitFor();
      assert.ok(report.interruptedJobReads > 0, 'The driver saw a failed read of this assigned order');
      assert.equal(await navigate.count(), 0);
      outcome = await buyer('rpc/decide_order_item_recovery', {
        p_proposal_id: proposal.id, p_decision: ar ? 'cancel_order' : 'approve',
      });
      assert.equal(outcome.status, ar ? 'cancelled' : 'approved');
    } finally {
      await page.unroute(jobQuery, offline);
    }
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const committed = await readOrder();
    assert.equal(committed.item_recovery_id, null);
    if (ar) {
      assert.equal(committed.status, 'cancelled');
      await visibleText('ملغي').or(page.getByTestId('driver-job-assignment-ended').filter({ visible: true })).first().waitFor();
      assert.equal(await pickup.count(), 0);
      assert.equal(await navigate.count(), 0);
    } else {
      assert.equal(committed.items[0].itemId, fixtureId(22));
      await visibleText(committed.items[0].name).waitFor();
      assert.equal(await visibleText(original.items[0].name).count(), 0);
      await held.waitFor({ state: 'hidden' });
      assert.equal(await pickup.count(), 0);
      await advance(kitchen, 'preparing');
      await advance(kitchen, 'ready');
      await pickup.waitFor({ timeout: 60_000 });
      report.approvedBag = committed.items[0].name;
    }
    await page.screenshot({ path: join(output, 'driver-decision-reconnected-' + locale + '.png') });
    report.outcome = outcome.status;
    report.stage = 'passed';
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      const current = await readOrder();
      if (current.item_recovery_id) {
        await buyer('rpc/decide_order_item_recovery', { p_proposal_id: current.item_recovery_id, p_decision: 'cancel_order' });
      } else if (!['cancelled', 'rejected', 'delivered'].includes(current.status)) {
        await advance(dispatch, 'cancelled');
      }
      const terminal = await readOrder();
      assert.ok(['cancelled', 'rejected', 'delivered'].includes(terminal.status));
      assert.equal(terminal.item_recovery_id, null);
      report.terminalStatus = terminal.status;
    } catch (error) {
      failures.push(error);
    }
    try {
      await rider('rpc/driver_ping', { p_lng: 34.3305, p_lat: 27.9107, p_status: 'offline' });
      const [driver] = await rider('drivers?' + new URLSearchParams({ id: 'eq.' + driverId, select: 'status' }));
      assert.equal(driver?.status, 'offline');
      report.driverOffline = true;
    } catch (error) {
      failures.push(error);
    }
    report.errors = failures.map(error => error.message);
    writeFileSync(join(output, 'driver-pickup-decision-' + locale + '.json'), JSON.stringify(report, null, 2));
  }
  if (failures.length) throw new AggregateError(failures, report.errors.join(' | '));
}
