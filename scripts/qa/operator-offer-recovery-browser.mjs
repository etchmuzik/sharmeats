import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signedApi } from './order-decision-browser.mjs';

const venue = 'e2e10000-0000-4000-8000-000000000001';
const dish = 'e2e10000-0000-4000-8000-000000000021';

export async function verifyOperatorOfferRecovery({ browser, origin, openBoard, fixture, output }) {
  const ops = await signedApi(fixture, fixture.users.ops);
  // The pickup scenario leaves this rider offline. Keep the manual offer
  // outside the 5 km auto radius so other accepted fixtures cannot reserve
  // the same slot during the intentionally interrupted response.
  const position = { p_lat: 27.9907, p_lng: 34.3305 };
  const driver = await signedApi(fixture, fixture.users.pickup_driver_ar);
  const [rider] = await ops('drivers?select=id,name&profile_id=eq.' + fixture.users.pickup_driver_ar.id);
  assert.ok(rider?.id);
  const results = [], failures = [];
  const rpc = name => new URL('/rest/v1/rpc/' + name, fixture.url).href;
  for (const locale of ['ar', 'en']) {
    const ar = locale === 'ar';
    const buyer = await signedApi(fixture, fixture.users['customer_' + locale]);
    const { ctx, page } = await openBoard(browser, origin, 'ops', locale, { width: 390, height: 844 });
    const record = { locale, stage: 'open ticket' };
    results.push(record);
    let id;
    try {
      await driver('rpc/driver_ping', { ...position, p_status: 'online' });
      const [ticket] = await buyer('rpc/place_order', {
        p_restaurant_id: venue, p_address_id: 'e2e10000-0000-4000-8000-00000000000' + (ar ? '6' : '7'),
        p_cart: [{ item_id: dish, quantity: 1 }], p_customer_phone: '+201000000000',
        p_payment_method: 'cash_on_delivery', p_idempotency_key: randomUUID(),
      });
      id = ticket.id;
      const path = origin + '/#order-' + id;
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      let blockReads = ar, originalAssignment, readCount = 0;
      const keys = [];
      await ctx.route(rpc('dispatch_offer_driver_once'), async route => {
        const body = route.request().postDataJSON();
        if (body?.p_order_id !== id) return route.continue();
        keys.push(body.p_request_id);
        if (keys.length === 1) {
          if (ar) {
            const committed = await route.fetch();
            if (!committed.ok()) {
              const error = await committed.json().catch(() => ({}));
              const reason = /^[A-Z_]{3,64}$/.test(error?.message) ? error.message : 'UNKNOWN';
              assert.fail('Offer failed with HTTP ' + committed.status() + ' ' + reason);
            }
            const [actual] = await committed.json();
            assert.equal(actual.order_id, id); assert.equal(actual.driver_id, rider.id);
            originalAssignment = actual.assignment_id;
          }
          return route.abort('failed');
        }
        return route.continue();
      });
      await ctx.route(rpc('get_dispatch_offer_receipt'), async route => {
        if (!keys.includes(route.request().postDataJSON()?.p_request_id)) return route.continue();
        readCount++;
        return blockReads ? route.abort('internetdisconnected') : route.continue();
      });
      record.stage = 'send offer';
      await page.locator('#order-' + id).getByRole('button', { name: ar ? 'أرسل عرضًا لسائق' : 'Offer to driver', exact: true }).click();
      await page.locator('#driver-roster').getByRole('button').filter({ hasText: rider.name }).click();
      const panel = page.getByTestId('offer-recovery-' + id);
      const check = panel.getByRole('button', { name: ar ? 'تحقّق من العرض' : 'Check offer', exact: true });
      const again = panel.getByRole('button', { name: ar ? 'أعد محاولة العرض الأصلي' : 'Retry original offer', exact: true });
      const awaiting = ar ? /في انتظار التأكيد/ : /No receipt yet/;
      await panel.getByText(awaiting).waitFor();
      assert.equal(keys.length, 1);
      assert.ok(readCount > 0);
      if (ar) {
        assert.ok(originalAssignment);
        await driver('rpc/driver_respond', { p_assignment_id: originalAssignment, p_accept: false });
      }
      record.stage = 'restore after reload';
      await page.reload({ waitUntil: 'domcontentloaded' });
      await panel.getByText(awaiting).waitFor();
      assert.equal(keys.length, 1, 'Restart must check the saved request without sending an offer');
      await page.screenshot({ path: join(output, 'dispatch-offer-recovery-' + locale + '.png') });
      if (ar) {
        blockReads = false;
        await check.click();
        await page.getByText(/رفض السائق هذا العرض/).waitFor();
      } else {
        await again.click();
        await page.getByText(/Offer sent\. Awaiting the driver/).waitFor();
      }
      await panel.waitFor({ state: 'detached' });
      const rows = await ops('order_assignments?select=id,status,driver_id&order_id=eq.' + id);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].driver_id, rider.id);
      assert.equal(rows[0].status, ar ? 'rejected' : 'offered');
      assert.equal(new Set(keys).size, 1);
      assert.equal(keys.length, ar ? 1 : 2);
      if (!ar) await driver('rpc/driver_respond', { p_assignment_id: rows[0].id, p_accept: false });
      Object.assign(record, { stage: 'passed', orderId: id, assignmentId: rows[0].id,
        attemptedPosts: keys.length, differentRequestKeys: new Set(keys).size, assignmentRows: rows.length,
        verifiedStatus: rows[0].status, receiptReads: readCount });
    } catch (error) {
      failures.push(error);
      await page.screenshot({ path: join(output, 'dispatch-offer-failed-' + locale + '.png'), timeout: 3000 }).catch(() => {});
      console.error('FAIL operator offer recovery', locale, record.stage, error.message);
    } finally {
      if (id) await ops('rpc/advance_order_status', { p_order_id: id, p_new_status: 'cancelled', p_note: 'End disposable offer check' }).catch(error => failures.push(error));
      await driver('rpc/driver_ping', { ...position, p_status: 'offline' }).catch(error => failures.push(error));
      await ctx.close();
    }
  }
  writeFileSync(join(output, 'dispatch-offer-recovery.json'), JSON.stringify(results, null, 2));
  if (failures.length) throw new AggregateError(failures, 'Operator offer recovery');
}
