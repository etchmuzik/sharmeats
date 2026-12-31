// Courier in the real customer and rider apps (React Native Web) on a throwaway
// local Supabase. First with the service off, exactly as migration 318 leaves
// it: neither app may show anything. Then opened for invited testers here only,
// one parcel per language from booking to delivery, and closed again.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { courierCopy as customerCopy } from '../../apps/customer/src/courier/text.ts';
import { courierCopy as riderCopy } from '../../apps/driver/src/courierCopy.ts';
import { createOrderRoleBrowser } from './order-role-browser.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const fixture = JSON.parse(readFileSync(process.env.E2E_BROWSER_ACCOUNTS_PATH, 'utf8'));
const output = resolve(process.env.E2E_BROWSER_ARTIFACTS ?? 'browser-artifacts');
mkdirSync(output, { recursive: true });
const { serve, openContext, signInStaff } = createOrderRoleBrowser(fixture); // refuses anything but the local stack
const sql = query => execFileSync('psql', ['postgresql://postgres:postgres@127.0.0.1:54322/postgres', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-c', query],
  { encoding: 'utf8' }).trim();
const uuid = value => { assert.match(value, /^[0-9a-f-]{36}$/); return value; };
const locales = ['en', 'ar'];
const rider = uuid(sql(`select id from public.drivers where profile_id = '${uuid(fixture.users.driver_b.id)}'`));
const startsWith = text => new RegExp('^' + text.split('{')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const words = Object.fromEntries(locales.map(locale => [locale, { ...customerCopy[locale], rider: riderCopy[locale] }]));

async function customerSeesNothing(page, metro, locale, why) {
  for (const path of ['/home', '/courier']) {
    const asked = page.waitForResponse(response => response.url().endsWith('/rpc/courier_options'));
    await page.goto(metro.url + path, { waitUntil: 'domcontentloaded' });
    const answer = await (await asked).json();
    assert.deepEqual(answer, { available: false, sign_in: false }, why);
    // The parcel address itself leads back to the normal home screen.
    await page.waitForURL(url => url.pathname === '/home');
    await page.getByRole('tab').first().waitFor();
    await page.waitForTimeout(1500);
    assert.equal(await page.getByTestId('courier-open').count(), 0, why);
    assert.ok(!(await page.locator('body').innerText()).includes(words[locale].title), why);
  }
}

async function riderSeesNothing(page, locale) {
  const asked = page.waitForResponse(response => response.url().endsWith('/rpc/my_courier_work'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  const answer = await (await asked).json();
  assert.ok(answer.allowed === false && answer.job === null && answer.offers.length === 0);
  await page.waitForTimeout(1500);
  assert.equal(await page.getByTestId('courier-offer').count() + await page.getByTestId('courier-job').count(), 0);
  assert.ok(!(await page.locator('body').innerText()).includes(words[locale].rider.offer));
}

const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const choice = (page, name) => page.getByRole('tab', { name, exact: typeof name === 'string' });
const fill = (page, name, text) => page.getByRole('textbox', { name, exact: typeof name === 'string' }).fill(text);
const shot = async (page, name) => {
  await page.screenshot({ path: resolve(output, 'courier-' + name + '.png'), fullPage: true });
  await fitsPhone(page, name);
};

async function fitsPhone(page, name) {
  const size = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, screen: innerWidth }));
  assert.ok(size.page <= size.screen + 1, name + ' is wider than the phone');
}

async function book(page, ctx, metro, locale) {
  const say = words[locale];
  await ctx.grantPermissions(['geolocation'], { origin: metro.url });
  await page.goto(metro.url + '/home', { waitUntil: 'domcontentloaded' });
  // Each disposable customer starts without a recorded version of the app's own terms.
  await button(page, locale === 'ar' ? 'أوافق' : 'I agree').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByTestId('courier-open').scrollIntoViewIfNeeded();
  await shot(page, locale + '-1-home');
  await page.getByTestId('courier-open').click();
  const ends = [
    [27.9107, 34.3305, say.stepPickup, say.yourName, say.yourPhone, locale === 'ar' ? 'سارة' : 'Sara', '+201000000002'],
    [27.9250, 34.3420, say.stepDropoff, say.theirName, say.theirPhone, locale === 'ar' ? 'عمر' : 'Omar', '+201000000009'],
  ];
  for (const [latitude, longitude, heading, nameLabel, phoneLabel, name, phone] of ends) {
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    assert.equal(await page.getByTestId('address-pin-status').count(), 0, 'Neither end may start with a guessed pin');
    await ctx.setGeolocation({ latitude, longitude, accuracy: 8 });
    await page.getByTestId('address-locate').click();
    await page.getByTestId('address-pin-status').waitFor();
    await fill(page, say.address, locale === 'ar' ? 'الهضبة، مبنى ٤' : 'Hadaba, building 4');
    await fill(page, nameLabel, name);
    await fill(page, phoneLabel, phone);
    if (heading === say.stepPickup) await shot(page, locale + '-2-pickup');
    await button(page, say.next).click();
  }
  await choice(page, say.documents).click();
  await choice(page, startsWith(say.upTo)).first().click();
  await fill(page, startsWith(say.value), '1001');
  await button(page, say.next).click();
  await page.getByText(say.errValue, { exact: true }).waitFor();
  await fill(page, startsWith(say.value), '1000');
  await shot(page, locale + '-3-parcel');
  await button(page, say.next).click();
  const confirm = button(page, startsWith(say.book));
  await confirm.waitFor();
  assert.equal(await confirm.isDisabled(), true, 'Nothing can be booked before the terms are accepted');
  await page.getByText(say.payCash, { exact: true }).waitFor();
  await page.getByText(startsWith(say.payBack)).waitFor();
  await choice(page, say.showTerms).click();
  const terms = JSON.parse(sql(`select v.terms -> '${locale}' from public.delivery_service_configs c join public.delivery_parcel_policy_versions v on v.id = c.parcel_policy_version_id`));
  const shown = await page.getByTestId('courier-terms').innerText();
  for (const line of terms) assert.ok(shown.includes(line), 'A term is missing on screen: ' + line);
  await shot(page, locale + '-4-review');
  await choice(page, say.terms).click();
  await confirm.click();
  await page.waitForURL(url => /^\/courier\/[0-9a-f-]{36}$/.test(url.pathname));
  await page.getByRole('heading', { name: say.finding, exact: true }).waitFor();
  return uuid(new URL(page.url()).pathname.split('/')[2]);
}

async function codeOf(page, label) {
  const code = page.getByLabel(startsWith(label + ': '));
  await code.waitFor();
  const digits = (await code.innerText()).trim();
  assert.match(digits, /^\d{4}$/);
  return digits;
}

async function deliver(customer, driver, job, locale) {
  const say = words[locale], does = say.rider;
  // Going online needs a real position, so the rider does it as usual.
  sql(`update public.drivers set status = 'offline' where id = '${rider}'`);
  await driver.context().grantPermissions(['geolocation'], { origin: new URL(driver.url()).origin });
  await driver.context().setGeolocation({ latitude: 27.9100, longitude: 34.3300, accuracy: 8 });
  await driver.reload({ waitUntil: 'domcontentloaded' });
  const toggle = driver.getByLabel(locale === 'ar' ? 'استقبال عروض التوصيل' : 'Receive delivery offers', { exact: true });
  await toggle.waitFor();
  await Promise.all([driver.waitForEvent('dialog').then(dialog => dialog.accept()), toggle.click()]);
  for (let tries = 0; sql(`select status = 'online' and last_ping_at > now() - interval '1 minute' from public.drivers where id = '${rider}'`) !== 't'; tries++) {
    assert.ok(tries < 60, 'The rider did not come online');
    await driver.waitForTimeout(500);
  }
  sql(`select private.courier_offer('${job}', '${rider}', null, 'browser-check')`);
  const offer = driver.getByTestId('courier-offer');
  await offer.waitFor();
  await shot(driver, locale + '-5-rider-offer');
  await offer.getByRole('button', { name: does.accept, exact: true }).click();
  const task = driver.getByTestId('courier-job');
  const press = name => task.getByRole('button', { name, exact: true }).click();
  await task.getByRole('heading', { name: does.goPickup, exact: true }).waitFor();
  await press(does.arrived);
  await task.getByRole('textbox', { name: does.pickupCode, exact: true }).fill(await codeOf(customer, say.pickupCode));
  await shot(driver, locale + '-6-rider-collect');
  await customer.getByTestId('courier-map').waitFor();
  await shot(customer, locale + '-7-customer-tracking');
  await press(does.collectAction);
  await task.getByRole('textbox', { name: does.dropoffCode, exact: true }).fill(await codeOf(customer, say.deliveryCode));
  await press(does.deliver);
  await task.waitFor({ state: 'detached' });
  assert.equal(sql(`select status from public.drivers where id = '${rider}'`), 'online', 'The rider is free for the next job');
  await customer.getByRole('heading', { name: say.delivered, exact: true }).waitFor();
  assert.equal(sql(`select status || ' ' || (select sum(delta_egp) from public.driver_cash_ledger l where l.driver_id = '${rider}' and l.note like '%' || j.public_reference || '%')
    from public.delivery_jobs j where id = '${job}' and cash_collected_at is not null`).split(' ')[0], 'delivered');
}

const browser = await chromium.launch({ headless: true });
const servers = [], errors = [];
try {
  const customerMetro = await serve('customer', 8461); servers.push(customerMetro);
  const driverMetro = await serve('driver', 8463); servers.push(driverMetro);
  const seats = {};
  for (const locale of locales) {
    const customer = await openContext(browser, 'customer', customerMetro, fixture.users['customer_' + locale], locale);
    const driver = await openContext(browser, 'driver', driverMetro, fixture.users.driver_b, locale);
    seats[locale] = { customer, driver };
    try {
      await signInStaff(driver.page, driverMetro, 'driver', fixture.users.driver_b);
      await customerSeesNothing(customer.page, customerMetro, locale, 'Courier is off, so the customer app must not show it');
      await riderSeesNothing(driver.page, locale);
      await customer.page.screenshot({ path: resolve(output, 'courier-off-customer-' + locale + '.png') });
      await driver.page.screenshot({ path: resolve(output, 'courier-off-rider-' + locale + '.png') });
      console.log('PASS courier off: nothing shown to customer or rider', locale);
    } catch (error) { errors.push(error); await fail(seats[locale], locale, 'off', error); }
  }
  sql("update public.delivery_service_configs set launch_stage = 'customer_private', intake_state = 'open'");
  for (const locale of locales) {
    sql(`insert into public.delivery_customer_pilot_access (user_id, service_area_id) select '${uuid(fixture.users['customer_' + locale].id)}', service_area_id from public.delivery_service_configs`);
  }
  sql(`insert into public.delivery_driver_pilot_access (driver_id, service_area_id) select '${rider}', service_area_id from public.delivery_service_configs`);
  for (const locale of locales) {
    const { customer, driver } = seats[locale];
    try {
      const job = await book(customer.page, customer.ctx, customerMetro, locale);
      await deliver(customer.page, driver.page, job, locale);
      await driver.ctx.close(); // the next language signs in as the same rider
      console.log('PASS courier parcel booked, collected and delivered', locale);
    } catch (error) { errors.push(error); await fail(seats[locale], locale, 'on', error); }
  }
  sql("update public.delivery_service_configs set launch_stage = 'disabled', intake_state = 'closed'");
  for (const locale of locales) {
    // Turned off again: the way in is gone, and a finished parcel stays readable.
    const { page } = seats[locale].customer;
    try {
      const asked = page.waitForResponse(response => response.url().endsWith('/rpc/courier_options'));
      await page.goto(customerMetro.url + '/home', { waitUntil: 'domcontentloaded' });
      await asked;
      await page.waitForTimeout(1500);
      assert.equal(await page.getByTestId('courier-open').count(), 0);
      console.log('PASS courier closed again', locale);
    } catch (error) { errors.push(error); await fail(seats[locale], locale, 'closed', error); }
  }
} finally {
  await browser.close();
  for (const server of servers) server.close();
}
if (errors.length) process.exitCode = 1;

async function fail(seat, locale, stage, error) {
  console.error(sql(`select coalesce(string_agg(event_type || ' ' || coalesce(to_status, ''), ', ' order by occurred_at), 'no parcel yet') from public.delivery_job_events`));
  console.error('FAIL courier', stage, locale, String(error.message).split('\n').slice(0, 18).join('\n'));
  for (const role of ['customer', 'driver']) {
    const { page, errors: seen } = seat[role];
    if (page.isClosed()) continue;
    if (seen.length) console.error(role, seen.join(', '));
    await shot(page, ['failure', stage, locale, role].join('-')).catch(() => {});
    // Synthetic people and places only, so what the screen says can go in the log.
    const seenText = await page.evaluate(() => location.pathname + ' ' + document.visibilityState + ' | ' + document.body.innerText.replace(/\s*\n\s*/g, ' / ').slice(0, 1200)
      + ' | ' + Array.from(document.querySelectorAll('[aria-label]'), node => node.getAttribute('aria-label')).join(' ; ').slice(0, 800)).catch(() => '');
    console.error(role, 'saw', seenText);
  }
}
