import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signedApi } from './order-decision-browser.mjs';

const venue = 'e2e10000-0000-4000-8000-000000000001';
const address = 'e2e10000-0000-4000-8000-000000000007';
const meal = 'e2e10000-0000-4000-8000-000000000021';

export async function verifyScheduledDispatch({ browser, origin, openBoard, fixture, output }) {
  const buyer = await signedApi(fixture, fixture.users.customer_en);
  const cook = await signedApi(fixture, fixture.users.cook);
  const ops = await signedApi(fixture, fixture.users.ops);
  const [previous] = await buyer('orders?select=sla_minutes&restaurant_id=eq.' + venue + '&address_id=eq.' + address + '&order=placed_at.desc&limit=1');
  assert.ok(Number.isInteger(previous?.sla_minutes) && previous.sla_minutes >= 0, 'Expected a quoted order for this route');
  const contexts = [];
  const report = { stage: 'open board' };
  try {
    for (const locale of ['ar', 'en']) {
      const session = await openBoard(browser, origin, 'ops', locale, { width: 390, height: 844 });
      contexts.push({ ...session, locale });
      await session.page.goto(origin, { waitUntil: 'domcontentloaded' });
      await session.page.locator('.dispatch-board').waitFor();
    }
    report.stage = 'place scheduled order';
    const [quote] = await buyer('rpc/quote_checkout', { p_restaurant_id: venue, p_address_id: address, p_subtotal_egp: 100 });
    const scheduledFor = new Date(Date.now() + (previous.sla_minutes * 60 + 45) * 1000).toISOString();
    const [receipt] = await buyer('rpc/place_order', {
      p_restaurant_id: venue, p_address_id: address, p_payment_method: 'cash_on_delivery', p_scheduled_for: scheduledFor,
      p_customer_phone: '+201000000000', p_idempotency_key: randomUUID(), p_expected_total_egp: quote.total_egp,
      p_cart: [{ item_id: meal, quantity: 1, modifier_option_ids: [], expected_base_price_egp: 100, expected_item_name: 'Plain falafel' }],
    });
    const id = receipt.id;
    await cook('rpc/advance_order_status', { p_order_id: id, p_new_status: 'accepted', p_note: null });
    const [order] = await buyer('orders?id=eq.' + id + '&select=sla_minutes,scheduled_for,status');
    assert.equal(order.status, 'accepted');
    const release = await ops('rpc/dispatch_offer_at', { p_scheduled_for: order.scheduled_for, p_sla_minutes: order.sla_minutes });
    const opens = Date.parse(release);
    assert.equal(opens, Date.parse(order.scheduled_for) - order.sla_minutes * 60_000);
    assert.ok(opens > Date.now(), 'The signed fixture must still be ahead of its dispatch window');
    Object.assign(report, { stage: 'future ticket', orderId: id, scheduledFor: order.scheduled_for, dispatchOpensAt: release });
    await Promise.all(contexts.map(async ({ page, locale }) => {
      await page.goto(origin + '/#order-' + id, { waitUntil: 'domcontentloaded' });
      const ticket = page.getByTestId('scheduled-dispatch').locator('#order-' + id);
      await ticket.getByText(locale === 'ar' ? /تبدأ عروض التوصيل/ : /Driver offers from/).waitFor();
      assert.equal(Date.parse(await ticket.locator('time').nth(0).getAttribute('datetime')), Date.parse(order.scheduled_for));
      assert.equal(Date.parse(await ticket.locator('time').nth(1).getAttribute('datetime')), opens);
      assert.equal(await ticket.locator('.assign-button').count(), 0);
      await page.screenshot({ path: join(output, 'scheduled-dispatch-' + locale + '.png') });
    }));
    assert.ok(Date.now() < opens);
    assert.deepEqual(await ops('order_assignments?select=id&order_id=eq.' + id), []);
    report.stage = 'wait for the actual dispatch window';
    await Promise.all(contexts.map(async ({ page }) => {
      await page.waitForFunction(id => {
        const ticket = document.getElementById('order-' + id);
        return ticket && !ticket.closest('[data-testid="scheduled-dispatch"]') && (ticket.querySelector('.assign-button') || ticket.querySelector('.assigned-rider'));
      }, id, { timeout: Math.max(60_000, opens - Date.now() + 30_000) });
    }));
    assert.ok(Date.now() >= opens);
    Object.assign(report, { stage: 'passed', languages: ['ar','en'], assignmentsBeforeWindow: 0, openedWithoutOperator: true });
  } finally {
    await Promise.all(contexts.map(({ ctx }) => ctx.close()));
    writeFileSync(join(output, 'scheduled-dispatch.json'), JSON.stringify(report, null, 2));
  }
}
