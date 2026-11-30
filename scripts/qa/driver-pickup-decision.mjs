import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signedApi } from './order-decision-browser.mjs';

const fixtureId = n => 'e2e10000-0000-4000-8000-' + String(n).padStart(12, '0');

export async function verifyDriverPickupDecision({ page, metro, fixture, locale, output }) {
  const ar = locale === 'ar';
  const [buyer, kitchen, rider, dispatch] = await Promise.all(['pickup_customer', 'cook', 'driver_b', 'ops']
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
  const report = { locale, orderId: id, stage: 'assigned to the authenticated driver' };
  try {
    const [offer] = await dispatch('rpc/dispatch_offer_driver_once', {
      p_request_id: randomUUID(), p_order_id: id, p_driver_id: fixtureId(9), p_previous_offer_id: null,
    });
    await rider('rpc/driver_respond', { p_assignment_id: offer.assignment_id, p_accept: true });
    await advance(kitchen, 'accepted');
    const original = await readOrder();
    await page.goto(metro.url + '/home', { waitUntil: 'domcontentloaded' });
    const card = page.getByRole('button', { name: new RegExp(original.short_code) });
    await card.waitFor();
    const heldLabel = ar ? 'الاستلام متوقف مؤقتًا' : 'Pickup on hold';
    const held = page.getByText(heldLabel, { exact: true });
    const pickup = page.getByRole('button', { name: ar ? 'تم الاستلام من المطعم' : 'Picked up from restaurant', exact: true });
    const navigate = page.getByRole('button', { name: ar ? 'الاتجاه إلى المطعم' : 'Navigate to restaurant', exact: true });
    const started = Date.now();
    const proposal = await kitchen('rpc/propose_order_item_recovery', {
      p_order_id: id, p_line_index: 0, p_expected_line: original.items[0],
      p_replacement_id: fixtureId(ar ? 23 : 22), p_previous_id: null,
    });
    assert.equal(proposal.status, 'pending');
    await held.waitFor({ timeout: 60_000 });
    report.homeHoldObservedMs = Date.now() - started;
    await card.click();
    await page.waitForURL(url => url.pathname === '/job/' + id);
    await held.waitFor();
    await page.getByText(original.items[0].name, { exact: true }).waitFor();
    assert.equal(await pickup.count(), 0);
    assert.equal(await navigate.count(), 0);
    await page.screenshot({ path: join(output, 'driver-held-bag-' + locale + '.png') });
    report.stage = 'decision committed during a driver read outage';

    const jobQuery = url => url.origin === new URL(fixture.url).origin && url.pathname === '/rest/v1/order_assignments'
      && url.searchParams.get('order_id') === 'eq.' + id;
    const offline = route => route.abort('internetdisconnected');
    await page.route(jobQuery, offline);
    let outcome;
    try {
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry', exact: true }).waitFor();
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
      await page.getByText('ملغي', { exact: true }).first().or(page.getByTestId('driver-job-assignment-ended')).first().waitFor();
      assert.equal(await pickup.count(), 0);
      assert.equal(await navigate.count(), 0);
    } else {
      assert.equal(committed.items[0].itemId, fixtureId(22));
      await page.getByText(committed.items[0].name, { exact: true }).waitFor();
      assert.equal(await page.getByText(original.items[0].name, { exact: true }).count(), 0);
      await held.waitFor({ state: 'detached' });
      assert.equal(await pickup.count(), 0);
      await advance(kitchen, 'preparing');
      await advance(kitchen, 'ready');
      await pickup.waitFor({ timeout: 60_000 });
      report.approvedBag = committed.items[0].name;
    }
    await page.screenshot({ path: join(output, 'driver-decision-reconnected-' + locale + '.png') });
    report.outcome = outcome.status;
    report.stage = 'passed';
  } finally {
    writeFileSync(join(output, 'driver-pickup-decision-' + locale + '.json'), JSON.stringify(report, null, 2));
    const current = await readOrder();
    if (current && !['cancelled', 'rejected', 'delivered'].includes(current.status)) await advance(dispatch, 'cancelled');
  }
}
