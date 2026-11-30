import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareAfterLostReply } from './restaurant-ticket-action-recovery.mjs';
import { verifyKitchenReviewedRequest } from './restaurant-reviewed-recovery.mjs';
import { signedApi } from './order-decision-browser.mjs';

const fixtureId = n => 'e2e10000-0000-4000-8000-' + String(n).padStart(12, '0');

export async function verifyScheduledKitchen({ page, metro, locale, fixture, output }) {
  const ar = locale === 'ar';
  const venue = fixtureId(1), address = fixtureId(434);
  const [buyer, ops] = await Promise.all([signedApi(fixture, fixture.users.queue_customer), signedApi(fixture, fixture.users.ops)]);
  const [dropoff] = await buyer('addresses?select=geo&id=eq.' + address);
  const [[quote], [estimate]] = await Promise.all([
    buyer('rpc/quote_checkout', { p_restaurant_id: venue, p_address_id: address, p_subtotal_egp: 200 }),
    buyer('rpc/delivery_feasibility', { p_restaurant_id: venue, p_dropoff: dropoff.geo }),
  ]);
  assert.ok(estimate.in_range && Number.isInteger(estimate.eta_minutes));
  const scheduled = new Date(Date.now() + estimate.eta_minutes * 60_000 + 45_000).toISOString();
  const meal = { item_id: fixtureId(21), quantity: 1, modifier_option_ids: [], expected_item_name: 'Plain falafel', expected_base_price_egp: 100 };
  const [receipt] = await buyer('rpc/place_order', { p_restaurant_id: venue, p_address_id: address,
    p_cart: [meal, { ...meal, notes: 'Sauce separately' }],
    p_payment_method: 'cash_on_delivery', p_idempotency_key: randomUUID(), p_customer_phone: '+201000000000',
    p_expected_total_egp: quote.total_egp, p_scheduled_for: scheduled });
  const id = receipt.id;
  const report = { id, locale, stage: 'acknowledge ticket', scheduledFor: scheduled };
  const row = section => page.getByTestId('kitchen-queue-' + section + '-' + id);
  const read = async () => (await buyer('orders?' + new URLSearchParams({ id: 'eq.' + id,
    select: 'id,short_code,status,placed_at,scheduled_for,sla_minutes,kitchen_start_at,kitchen_ready_by,item_recovery_id' })))[0];
  const dateText = value => new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', { timeZone: 'Africa/Cairo',
    weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
  const targets = async (scope, order) => {
    const target = scope.getByTestId('kitchen-targets-' + id);
    // Use the order's saved dates and the kitchen time zone for both viewports.
    await target.getByText((ar ? 'بدء التحضير ' : 'Start prep ') + dateText(order.kitchen_start_at) +
      (ar ? ' بتوقيت القاهرة' : ' (Cairo time)'), { exact: true }).waitFor();
    await target.getByText((ar ? 'يُجهّز بحلول ' : 'Ready by ') + dateText(order.kitchen_ready_by) +
      (ar ? ' بتوقيت القاهرة' : ' (Cairo time)'), { exact: true }).waitFor();
  };
  async function captureQueueTicket(section) {
    const card = row(section);
    const header = card.getByRole('button', { name: ar ? /^فتح الطلب / : /^Open order / });
    await card.evaluate(element => element.scrollIntoView({ block: 'center' }));
    // Wait until the sliding ticket is stable and its header can receive a tap.
    // The section wrapper exists before Reanimated has painted its child.
    await header.click({ trial: true });
    await page.screenshot({ path: join(output, 'restaurant-schedule-' + section + '-' + locale + '.png'),
      animations: 'disabled' });
  }
  try {
    await page.goto(metro.url + '/home', { waitUntil: 'domcontentloaded' });
    const order = await read();
    assert.equal(order.status, 'placed');
    const start = Date.parse(order.kitchen_start_at);
    assert.ok(Date.now() < start && start < Date.parse(order.kitchen_ready_by));
    report.startsAt = order.kitchen_start_at;
    report.readyBy = order.kitchen_ready_by;
    const action = (section, label) => row(section).getByRole('button', { name: (ar ? label + ' للطلب ' : label + ' for order ') + order.short_code, exact: true });
    await row('new').getByRole('button', { name: (ar ? 'قبول الطلب ' : 'Accept order ') + order.short_code, exact: true }).click();
    await row('upcoming').waitFor();
    await targets(row('upcoming'), order);
    assert.equal(await action('upcoming', ar ? 'بدء التحضير' : 'Start preparing').count(), 0);
    assert.equal((await read()).status, 'accepted');
    await row('upcoming').getByRole('button', { name: ar ? /^فتح الطلب / : /^Open order / }).click();
    await page.waitForURL(url => url.pathname === '/order/' + id);
    await targets(page.getByTestId('kitchen-detail-' + id), order);
    await page.screenshot({ path: join(output, 'restaurant-schedule-detail-' + locale + '.png') });
    await page.goBack();
    await row('upcoming').waitFor();
    await captureQueueTicket('upcoming');
    assert.ok(Date.now() < start);
    report.stage = 'wait for preparation window';
    if (ar) {
      // Suspend the real Chromium page across the clock boundary. The kitchen
      // must reclassify its existing order when the page resumes without taps.
      const tab = await page.context().newCDPSession(page);
      try {
        await tab.send('Page.setWebLifecycleState', { state: 'frozen' });
        await delay(Math.max(0, start - Date.now()) + 300);
      } finally {
        await tab.send('Page.setWebLifecycleState', { state: 'active' });
        await tab.detach();
      }
      report.suspendedAcrossStart = true;
    }
    const prepare = action('kitchen', ar ? 'بدء التحضير' : 'Start preparing');
    await prepare.waitFor({ timeout: Math.max(60_000, start - Date.now() + 25_000) });
    assert.ok(Date.now() >= start);
    assert.equal(await row('upcoming').count(), 0);
    assert.equal((await read()).status, 'accepted');
    report.openedWithoutNavigation = true;
    report.stage = 'confirm a lost preparation acknowledgement';
    report.actionRecovery = await prepareAfterLostReply({ page, metro, api: new URL(fixture.url), order, locale, prepare, read });
    report.stage = 'hold for a customer decision';
    await row('kitchen').getByRole('button', { name: ar ? /^فتح الطلب / : /^Open order / }).click();
    const { proposal, report: reviewed } = await verifyKitchenReviewedRequest({ page, fixture, locale, id, buyer, output });
    report.reviewedRequest = reviewed;
    await page.goBack();
    await row('held').waitFor();
    assert.equal(await action('held', ar ? 'تحديد كجاهز' : 'Mark ready').count(), 0);
    assert.equal((await read()).item_recovery_id, proposal.id);
    await captureQueueTicket('held');
    report.heldWithoutAdvancing = true;
    report.stage = 'read a ticket from a pre-target API';
    const legacy = await page.context().newPage();
    let rejected = 0;
    try {
      const ticketUrl = url => url.origin === new URL(fixture.url).origin && url.pathname === '/rest/v1/orders'
        && url.searchParams.get('id') === 'eq.' + id;
      await legacy.route(ticketUrl, route => {
        if (!new URL(route.request().url()).searchParams.get('select')?.includes('kitchen_start_at')) return route.continue();
        rejected++;
        return route.fulfill({ status: 400, contentType: 'application/json',
          body: JSON.stringify({ code: '42703', message: 'column orders.kitchen_start_at does not exist' }) });
      });
      // Only the new-column read is simulated. The fallback is served by the
      // real API under this restaurant's session, with its original row scope.
      const [fallback] = await Promise.all([legacy.waitForResponse(response => {
        const url = new URL(response.url());
        const fields = url.searchParams.get('select') ?? '';
        return ticketUrl(url) && response.ok() && fields.includes('sla_minutes') && !fields.includes('kitchen_start_at');
      }), legacy.goto(metro.url + '/order/' + id, { waitUntil: 'domcontentloaded' })]);
      const row = await fallback.json();
      const ticket = Array.isArray(row) ? row[0] : row;
      assert.equal(ticket.id, id);
      assert.equal(ticket.sla_minutes, order.sla_minutes);
      assert.equal(ticket.kitchen_ready_by, undefined);
      const historicalStart = Math.max(Date.parse(ticket.placed_at), Date.parse(ticket.scheduled_for) - ticket.sla_minutes * 60_000);
      const labels = legacy.getByTestId('kitchen-targets-' + id);
      await labels.getByText((ar ? 'بدء التحضير ' : 'Start prep ') + dateText(historicalStart) +
        (ar ? ' بتوقيت القاهرة' : ' (Cairo time)'), { exact: true }).waitFor();
      assert.equal(await labels.getByText(ar ? /يُجهّز بحلول/ : /Ready by/).count(), 0);
      assert.ok(rejected > 0);
      report.legacySchemaReadback = { id: ticket.id, preparationStart: new Date(historicalStart).toISOString(), readinessEstimateShown: false };
    } finally { await legacy.close(); }
    report.stage = 'follow the customer decision on the same tablet';
    await row('held').getByRole('button', { name: ar ? /^فتح الطلب / : /^Open order / }).click();
    const recovery = page.getByTestId('kitchen-item-recovery-' + id);
    await recovery.getByText(ar ? /ننتظر قرار العميل/ : /Waiting for the customer/).waitFor();
    const decision = await buyer('rpc/decide_order_item_recovery', {
      p_proposal_id: proposal.id, p_decision: ar ? 'approve' : 'cancel_order',
    });
    assert.equal(decision.status, ar ? 'approved' : 'cancelled');
    await recovery.getByText(ar ? 'وافق العميل على البديل' : 'The customer cancelled the order.', { exact: true }).waitFor({ timeout: 35000 });
    if (ar) {
      const [updated] = await buyer('orders?select=items,status,total_egp,item_recovery_id&id=eq.' + id);
      assert.equal(updated.status, 'preparing'); assert.equal(updated.item_recovery_id, null); assert.equal(updated.total_egp, quote.total_egp);
      assert.equal(updated.items[0].name, 'Plain foul'); assert.equal(updated.items[1].notes, 'Sauce separately');
      await page.getByRole('button', { name: 'تحديد كجاهز للطلب ' + order.short_code, exact: true }).waitFor();
    } else {
      await page.reload({ waitUntil: 'domcontentloaded' });
      await recovery.getByText('The customer cancelled the order.', { exact: true }).waitFor();
      assert.equal(await recovery.getByTestId('kitchen-send-item-decision').count(), 0);
    }
    report.customerDecision = decision.status;
    report.stage = 'passed';
  } finally {
    writeFileSync(join(output, 'restaurant-schedule-' + locale + '.json'), JSON.stringify(report, null, 2));
    if ((await read()).status !== 'cancelled') await ops('rpc/advance_order_status', { p_order_id: id, p_new_status: 'cancelled', p_note: null });
  }
}
