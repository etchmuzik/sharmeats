import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signedApi } from './order-decision-browser.mjs';

export async function verifySavedRecovery({ page, metro, fixture, locale, output }) {
  const buyer = await signedApi(fixture, fixture.users['customer_' + locale]);
  const api = new URL(fixture.url);
  const venue = 'e2e10000-0000-4000-8000-000000000001';
  const id = 'e2e10000-0000-4000-8000-000000000021';
  const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
  const dishName = 'Plain falafel';
  const table = api.origin + '/rest/v1/favorite_items';
  const list = api.origin + '/rest/v1/rpc/my_favorite_items';
  const hasServerDish = async () => (await buyer('rpc/my_favorite_items', {})).some(row => row.menu_item_id === id);
  const fail = route => route.abort('internetdisconnected');
  const venueRequest = url => url.origin === api.origin && url.pathname === '/rest/v1/restaurants' && url.searchParams.get('id') === 'eq.' + venue;
  const resume = () => page.evaluate(() => window.dispatchEvent(new Event('online')));
  const report = { locale, stage: 'save menu item and venue' };
  try {
    await page.goto(metro.url + '/item/' + id, { waitUntil: 'domcontentloaded' });
    const [dishWrite] = await Promise.all([page.waitForResponse(r => r.url().split('?')[0] === table && r.request().method() === 'POST'),
      page.getByRole('button', { name: labels['saved.saveItem'], exact: true }).click()]);
    assert.ok(dishWrite.ok());
    assert.equal(await hasServerDish(), true);
    await page.goto(metro.url + '/restaurant/' + venue, { waitUntil: 'domcontentloaded' });
    const [venueWrite] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/rest/v1/favorites' && r.request().method() === 'POST'),
      page.getByRole('button', { name: labels['fav.add'], exact: true }).first().click()]);
    assert.ok(venueWrite.ok());
    await page.goto(metro.url + '/saved', { waitUntil: 'domcontentloaded' });
    const dish = page.getByTestId('saved-dish-' + id);
    const error = page.getByTestId('saved-read-error');
    await dish.waitFor();
    report.stage = 'failed saved reads';
    await page.route(list, fail);
    await resume();
    await error.getByText(labels['saved.itemsReadFailed'], { exact: true }).waitFor();
    await dish.getByText(dishName, { exact: true }).waitFor();
    assert.equal(await page.getByText(labels['saved.emptyItems'], { exact: true }).count(), 0);
    await page.getByTestId('saved-tab-places').click();
    await page.getByText('Handoff Kitchen', { exact: true }).first().waitFor();
    assert.equal(await error.count(), 0);
    const venueIndex = url => url.origin === api.origin && url.pathname === '/rest/v1/favorites';
    await page.route(venueIndex, fail);
    await resume();
    await error.getByText(labels['saved.placesReadFailed'], { exact: true }).waitFor();
    await page.getByText('Handoff Kitchen', { exact: true }).first().waitFor();
    await page.unroute(venueIndex, fail);
    await error.getByRole('button', { name: labels['common.retry'], exact: true }).click();
    await error.waitFor({ state: 'detached' });
    await page.route(venueRequest, fail);
    await resume();
    await error.getByText(labels['saved.placesReadFailed'], { exact: true }).waitFor();
    await page.getByText('Handoff Kitchen', { exact: true }).first().waitFor();
    await page.getByText(labels['restaurant.availabilityUnknown'], { exact: true }).first().waitFor();
    await page.screenshot({ path: join(output, 'saved-places-stale-' + locale + '.png') });
    await page.unroute(venueRequest, fail);
    await error.getByRole('button', { name: labels['common.retry'], exact: true }).click();
    await error.waitFor({ state: 'detached' });
    await page.getByTestId('saved-tab-items').click();
    await error.waitFor();
    await page.unroute(list, fail);
    await error.getByRole('button', { name: labels['common.retry'], exact: true }).click();
    await error.waitFor({ state: 'detached' });

    report.stage = 'remove while offline and restore across restart';
    const blockDelete = route => route.request().method() === 'DELETE' ? fail(route) : route.continue();
    const itemTableRequest = url => url.origin === api.origin && url.pathname === '/rest/v1/favorite_items';
    await page.route(itemTableRequest, blockDelete);
    await page.getByRole('button', { name: labels['saved.removeItem'] + ' · ' + dishName, exact: true }).click();
    await dish.waitFor({ state: 'detached' });
    assert.equal(await hasServerDish(), true, 'A lost delete must not fabricate a server confirmation');
    const loadedList = page.getByTestId(/^saved-(empty|list)-items$/);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await loadedList.waitFor();
    // Trigger the mounted screen's own read. A response handle from the
    // previous document can lose its Chromium request ID during navigation.
    await Promise.all([
      page.waitForResponse(r => r.url().split('?')[0] === list && r.request().method() === 'POST' && r.ok()),
      resume(),
    ]);
    assert.equal(await hasServerDish(), true, 'The signed owner still has the row while deletes are blocked');
    await loadedList.waitFor();
    assert.equal(await dish.count(), 0, 'The still-saved server row must not resurrect the local removal');
    report.signedRowPresentAfterRestart = true;
    await page.unroute(itemTableRequest, blockDelete);
    const [deletion] = await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/rest/v1/favorite_items' && r.request().method() === 'DELETE'),
      page.reload({ waitUntil: 'domcontentloaded' })]);
    assert.ok(deletion.ok());
    await loadedList.waitFor();
    assert.equal(await dish.count(), 0);
    assert.equal(await hasServerDish(), false);
    Object.assign(report, { stage: 'passed', staleDishVisible: true, staleVenueVisible: true, removalSurvivedRestart: true, serverRemovalConfirmed: true });
  } finally {
    writeFileSync(join(output, 'customer-saved-' + locale + '.json'), JSON.stringify(report, null, 2));
  }
}
