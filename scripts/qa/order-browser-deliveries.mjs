import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createOrderRoleBrowser } from './order-role-browser.mjs';
import { verifyReorder } from './order-reorder-browser.mjs';
import { verifyPortionRows } from './order-portion-distribution.mjs';

const gps = { latitude: 27.9107, longitude: 34.3305, accuracy: 8 };
const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGNQaSgQT45iAGIgCwAZoAPRWv9bCgAAAABJRU5ErkJggg==', 'base64');
const orderFields = 'id,user_id,short_code,status,payment_status,payment_method,total_egp,subtotal_egp,items,rider,assigned_driver_id,address_snapshot';

async function signInReader(fixture, user) {
  const response = await fetch(new URL('/auth/v1/token?grant_type=password', fixture.url), {
    method: 'POST', redirect: 'error', headers: { apikey: fixture.anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password: user.password }),
  });
  assert.equal(response.status, 200, 'Disposable test account authentication');
  const session = await response.json();
  assert.equal(session.user.id, user.id);
  return async (table, filters) => {
    const url = new URL('/rest/v1/' + table, fixture.url);
    url.search = new URLSearchParams(filters).toString();
    const read = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { apikey: fixture.anonKey, Authorization: 'Bearer ' + session.access_token } });
    assert.ok(read.ok, table + ' signed read returned ' + read.status);
    return read.json();
  };
}

function one(rows, name) {
  assert.equal(rows.length, 1, 'Expected one ' + name);
  return rows[0];
}

function rpc(page, api, name, matches) {
  return page.waitForResponse(response => response.request().method() === 'POST'
    && response.url() === api.origin + '/rest/v1/rpc/' + name
    && matches(response.request().postDataJSON())).then(response => {
      assert.ok(response.ok(), name + ' returned ' + response.status());
      return response;
    });
}

async function confirm(page, action, expectedText) {
  const dialog = page.waitForEvent('dialog').then(async shown => {
    const text = shown.message();
    await shown.accept();
    assert.ok(text.includes(expectedText), 'Driver confirmation must describe the action or exact amount');
  });
  await Promise.all([dialog, action()]);
}

async function waitForPresence(reader, driver) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const current = one(await reader('drivers', { id: 'eq.' + driver.id, select: 'status,last_ping_at' }), 'driver');
    if (current.status === 'online' && Date.now() - Date.parse(current.last_ping_at) < 60000) return;
    await delay(500);
  }
  throw new Error('Driver did not publish fresh foreground availability');
}

async function waitForAutoOffer(orderId, buyer, candidates, reads) {
  // Give the real 20-second dispatch sweep time to observe a newly-online rider.
  const start = Date.now();
  while (Date.now() - start < 125_000) {
    const order = one(await buyer('orders', { id: 'eq.' + orderId, select: 'assigned_driver_id' }), 'customer dispatch status');
    const recipient = candidates.get(order.assigned_driver_id);
    const rows = recipient ? await reads[recipient.role]('order_assignments', { order_id: 'eq.' + orderId,
      status: 'eq.offered', select: 'id,driver_id,assigned_by,offer_expires_at' }) : [];
    assert.ok(rows.length <= 1, 'A delivery can have only one active offer');
    if (rows.length && Date.parse(rows[0].offer_expires_at) > Date.now() + 3000) {
      assert.equal(rows[0].assigned_by, 'auto', 'Routine checkout must be offered automatically');
      return { ...rows[0], observedAfterMs: Date.now() - start };
    }
    await delay(1000);
  }
  throw new Error('Dispatch did not offer a ready order within the automatic recovery window');
}

async function acceptOffer({ driver, driverPage, reader, assignment, api, row }) {
  const id = row.browserCheckoutOrderId;
  await driverPage.bringToFront();
  await Promise.all([
    rpc(driverPage, api, 'driver_respond', body => body.p_assignment_id === assignment.id && body.p_accept === true),
    driverPage.getByTestId('accept-offer-' + assignment.id).click(),
  ]);
  await driverPage.waitForURL(url => url.pathname === '/job/' + id);
  const accepted = one(await reader('order_assignments', { order_id: 'eq.' + id, status: 'eq.accepted',
    select: 'id,driver_id' }), 'accepted offer');
  assert.equal(accepted.id, assignment.id);
  assert.equal(accepted.driver_id, driver.id);
  return { source: 'automatic offer', assignmentId: assignment.id, observedAfterMs: assignment.observedAfterMs };
}

async function drive({ page, api, row, output, reader, driverId }) {
  const id = row.browserCheckoutOrderId;
  const ar = row.customerLocale === 'ar';
  const button = name => page.getByRole('button', { name, exact: true });
  const bagCount = row.lines.reduce((total, line) => total + line.meals, 0);
  assert.equal(bagCount, 3, 'The customized checkout contains three meals across two recipe lines');
  const expectedBag = ar ? 'عدد القطع في الحقيبة · ' + bagCount.toLocaleString('ar-EG') : bagCount + ' items in the bag';
  await page.getByTestId('driver-bag-count').filter({ hasText: expectedBag }).waitFor();
  const statusChange = status => rpc(page, api, 'advance_order_status', body => body.p_order_id === id && body.p_new_status === status);
  await Promise.all([
    rpc(page, api, 'driver_ping', body => body.p_lat === gps.latitude && body.p_lng === gps.longitude),
    statusChange('picked_up'),
    confirm(page, () => button(ar ? 'تم الاستلام من المطعم' : 'Picked up from restaurant').click(),
      ar ? 'أبقِ هذه الصفحة مفتوحة' : 'Keep this tab open'),
  ]);
  await Promise.all([statusChange('out_for_delivery'), button(ar ? 'بدء التوصيل' : 'Start delivery').click()]);
  const camera = page.getByRole('button', { name: ar ? /التقط صورة تسليم اختيارية|التقط صورة التسليم المطلوبة/ : /Take (?:an optional|the required) handoff photo/ });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), camera.click()]);
  await chooser.setFiles({ name: 'stage-handoff.png', mimeType: 'image/png', buffer: photo });
  await button(ar ? 'إعادة تصوير صورة التسليم' : 'Retake the handoff photo').waitFor();
  await page.screenshot({ path: join(output, 'browser-delivery-driver-' + row.customerLocale + '.png') });
  const cashUrl = api.origin + '/rest/v1/rpc/mark_cod_collected';
  const payment = page.getByTestId('driver-job-payment');
  const confirmSettlement = () => rpc(page, api, 'mark_cod_collected', body => body.p_order_id === id && Number(body.p_amount) === row.totalEgp);
  const finish = () => confirm(page, () => button(ar ? 'إكمال التوصيل' : 'Complete delivery').click(), String(row.totalEgp));
  const proofRecorded = page.waitForResponse(response => response.ok() && response.request().method() === 'POST'
    && response.url() === api.origin + '/rest/v1/rpc/confirm_uploaded_delivery_proof'
    && response.request().postDataJSON()?.p_order_id === id);
  await Promise.all([proofRecorded, (async () => {
    if (ar) {
      await Promise.all([statusChange('delivered'), confirmSettlement(), finish()]);
      await page.waitForURL(url => url.pathname === '/home');
    } else {
      // Lose only the first ledger write, before it reaches the server. The driver
      // already handed over the meal, and must never be told to collect cash again.
      await page.route(cashUrl, route => route.fulfill({ status: 503, contentType: 'application/json',
        body: JSON.stringify({ message: 'Fixture connection interrupted' }) }), { times: 1 });
      await Promise.all([statusChange('delivered'), page.waitForResponse(r => r.url() === cashUrl && r.status() === 503), finish()]);
      await payment.getByText('Cash confirmation pending · ' + row.totalEgp + ' EGP', { exact: true }).waitFor();
      assert.equal(await payment.getByText(/^Collect /).count(), 0);
      const pending = one(await reader('orders', { id: 'eq.' + id, select: 'assigned_driver_id,total_egp,status,payment_status' }), 'unsettled delivery');
      assert.deepEqual(pending, { assigned_driver_id: driverId, total_egp: row.totalEgp, status: 'delivered', payment_status: 'pending' });
      assert.deepEqual(await reader('driver_cash_ledger', { ref_order_id: 'eq.' + id, reason: 'eq.cod_collected', select: 'id' }), []);
      await payment.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, 'driver-cash-pending-en.png') });
      await Promise.all([confirmSettlement(), confirm(page, () => button('Confirm cash received').click(), String(row.totalEgp))]);
    }
  })()]);
  await page.goto(new URL('/job/' + id, page.url()).href, { waitUntil: 'domcontentloaded' });
  await payment.getByText(ar ? 'تم تسجيل استلام النقدية · ' + row.totalEgp + ' ج.م'
    : 'Cash payment recorded · ' + row.totalEgp + ' EGP', { exact: true }).waitFor();
  assert.equal(await button(ar ? 'تأكيد استلام النقدية' : 'Confirm cash received').count(), 0);
  await payment.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'driver-cash-paid-' + row.customerLocale + '.png') });
}

async function verifyReceipt({ page, metro, row, output }) {
  const ar = row.customerLocale === 'ar';
  await page.goto(metro.url + '/order/' + row.browserCheckoutOrderId, { waitUntil: 'domcontentloaded' });
  const receipt = page.getByTestId('order-tracking-screen');
  await receipt.getByText(ar ? /^مدفوع\s*·\s*كاش عند الاستلام$/ : /^Paid\s*·\s*Cash on delivery$/).waitFor();
  await receipt.getByText(ar ? 'تم التسليم' : 'Delivered', { exact: true }).first().waitFor();
  await receipt.getByText('#' + row.shortCode, { exact: false }).first().waitFor();
  await verifyPortionRows(receipt.getByTestId(/^receipt-line-/), ar ? 'الصوص لوحده' : 'Sauce on the side', true);
  const total = receipt.getByText(ar ? 'الإجمالي' : 'Total', { exact: true }).locator('..');
  const amount = (await total.innerText()).replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[^0-9]/g, '');
  assert.equal(amount, String(row.totalEgp), 'Customer sees the amount the driver collected');
  await total.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'browser-delivery-receipt-' + row.customerLocale + '.png') });
}

export async function verifyBrowserDeliveries({ browser, fixture, orders, output, api }) {
  const { serve, openContext, signInStaff } = createOrderRoleBrowser(fixture);
  const driverMetro = await serve('driver', 8464);
  const results = [];
  const failures = [];
  let customerMetro;
  try {
    customerMetro = await serve('customer', 8465);
    const reads = Object.fromEntries(await Promise.all(['customer_ar', 'customer_en', 'driver_a', 'driver_b', 'ops'].map(async name =>
      [name, await signInReader(fixture, fixture.users[name])])));
    const drivers = await reads.ops('drivers', { profile_id: 'in.(' + fixture.users.driver_a.id + ',' + fixture.users.driver_b.id + ')',
      select: 'id,profile_id,name' });
    assert.equal(drivers.length, 2);
    for (const row of orders) {
      const id = row.browserCheckoutOrderId;
      const locale = row.customerLocale;
      const ar = locale === 'ar';
      const buyer = reads['customer_' + locale];
      const scope = { id: 'eq.' + id, select: orderFields };
      const record = { locale, orderId: id, shortCode: row.shortCode, stage: 'ready order' };
      results.push(record);
      const contexts = [];
      let current;
      try {
        const initial = one(await buyer('orders', scope), 'customer order');
        assert.equal(initial.user_id, fixture.users['customer_' + locale].id);
        assert.equal(initial.status, 'ready');
        assert.equal(initial.short_code, row.shortCode);
        assert.equal(initial.total_egp, row.totalEgp);
        assert.equal(initial.subtotal_egp, row.subtotalEgp);
        assert.equal(initial.payment_method, 'cash_on_delivery');
        assert.deepEqual(await reads[ar ? 'customer_en' : 'customer_ar']('orders', scope), []);
        record.stage = 'driver availability';
        const candidates = new Map();
        for (const driver of drivers) {
          const role = driver.profile_id === fixture.users.driver_a.id ? 'driver_a' : 'driver_b';
          const session = await openContext(browser, 'driver', driverMetro, fixture.users[role], locale);
          contexts.push(session.ctx);
          current = session;
          await session.ctx.grantPermissions(['geolocation', 'camera'], { origin: driverMetro.url });
          await session.ctx.setGeolocation(gps);
          await signInStaff(session.page, driverMetro, 'driver', fixture.users[role]);
          const toggle = session.page.getByLabel(ar ? 'استقبال عروض التوصيل' : 'Receive delivery offers', { exact: true });
          await toggle.waitFor();
          if (!(await toggle.isChecked())) {
            await confirm(session.page, () => toggle.click(), ar ? 'أبقِ هذه الصفحة مفتوحة' : 'Keep this tab open');
          }
          await waitForPresence(reads[role], driver);
          candidates.set(driver.id, { driver, role, session });
        }
        record.stage = 'automatic dispatch';
        const assignment = await waitForAutoOffer(id, buyer, candidates, reads);
        const recipient = candidates.get(assignment.driver_id);
        assert.ok(recipient, 'The assigned driver must belong to this signed staging cohort');
        const { driver, role: driverRole, session } = recipient;
        current = session;
        const reader = reads[driverRole];
        record.driver = driverRole;
        record.assignment = await acceptOffer({ driver, driverPage: current.page, reader, assignment, api, row });
        const assigned = one(await buyer('orders', scope), 'customer order with driver');
        assert.equal(assigned.rider.id, driver.id);
        assert.equal(assigned.assigned_driver_id, driver.id);
        record.stage = 'pickup, delivery, cash and proof';
        await drive({ page: current.page, api, row, output, reader, driverId: driver.id });
        record.stage = 'financial and ownership readback';
        const final = one(await buyer('orders', scope), 'delivered customer order');
        assert.deepEqual(final.items, initial.items);
        assert.deepEqual(final.address_snapshot, initial.address_snapshot);
        assert.equal(final.total_egp, initial.total_egp);
        assert.equal(final.subtotal_egp, initial.subtotal_egp);
        assert.equal(final.status, 'delivered');
        assert.equal(final.payment_status, 'paid');
        assert.equal(final.assigned_driver_id, driver.id);
        const cash = one(await reader('driver_cash_ledger', { ref_order_id: 'eq.' + id, select: 'driver_id,delta_egp' }), 'cash entry');
        assert.equal(cash.driver_id, driver.id);
        assert.equal(cash.delta_egp, final.total_egp);
        const earnings = one(await reader('driver_earnings', { order_id: 'eq.' + id, select: 'driver_id' }), 'earnings entry');
        assert.equal(earnings.driver_id, driver.id);
        const proof = one(await reads.ops('delivery_proofs', { order_id: 'eq.' + id, select: 'driver_id,storage_path' }), 'private proof receipt');
        assert.equal(proof.driver_id, driver.id);
        assert.ok(proof.storage_path.startsWith(driver.profile_id + '/' + id + '-'));
        record.stage = 'customer paid receipt';
        current = await openContext(browser, 'customer', customerMetro, fixture.users['customer_' + locale], locale);
        contexts.push(current.ctx);
        await verifyReceipt({ page: current.page, metro: customerMetro, row, output });
        Object.assign(record, { stage: 'passed', subtotalEgp: final.subtotal_egp, totalEgp: final.total_egp,
          lines: row.lines, payment: final.payment_status, finalStatus: final.status, cashEntries: 1, earningsEntries: 1, privatePhotoReceipts: 1 });
        console.log('PASS browser checkout to paid receipt', locale, row.shortCode);
        try {
          const checkout = one(await buyer('orders', { id: 'eq.' + id, select: 'idempotency_key' }), 'owned checkout receipt');
          await verifyReorder({ page: current.page, metro: customerMetro, row, output, api, buyer, receiptKey: checkout.idempotency_key });
          record.reorder = 'passed';
        } catch (error) {
          record.reorder = 'failed';
          failures.push(error);
          console.error('FAIL customer reorder', locale, error.message);
          await current.page.screenshot({ path: join(output, 'reorder-cart-failed-' + locale + '.png'), timeout: 3000 }).catch(() => {});
        }
      } catch (error) {
        console.error('FAIL browser delivery', locale, record.stage, error.message, current?.errors ?? []);
        await current?.page.screenshot({ path: join(output, 'browser-delivery-failed-' + locale + '.png'), timeout: 3000 }).catch(() => {});
        failures.push(error);
      } finally { await Promise.all(contexts.map(ctx => ctx.close())); }
    }
    if (failures.length) throw new AggregateError(failures, 'Same-order browser delivery acceptance');
  } finally {
    customerMetro?.close();
    driverMetro.close();
    writeFileSync(join(output, 'browser-delivery-evidence.json'), JSON.stringify({ appliedTo: 'Customer browser checkout orders verified ready on the kitchen and dispatch dashboards',
      staging: 'Disposable local Supabase, Chromium-controlled foreground GPS and synthetic handoff photo', results }, null, 2));
  }
}
