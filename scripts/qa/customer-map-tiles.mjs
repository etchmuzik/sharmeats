import assert from 'node:assert/strict';
import { join } from 'node:path';

/** Exercise only the map tile transport. The real buyer, order, receipt and
 * destination remain available through the normal customer application. */
export async function verifyCustomerMapRecovery({ page, metro, orderId, locale, output }) {
  const ar = locale === 'ar';
  const matchTile = url => url.origin === 'https://tile.openstreetmap.org';
  const fallback = page.getByTestId('street-map-fallback');
  const marker = page.getByLabel(ar ? 'موقع التوصيل' : 'Your delivery location', { exact: true });
  const track = page.getByTestId('order-tracking-screen');
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGNQaSgQT45iAGIgCwAZoAPRWv9bCgAAAABJRU5ErkJggg==', 'base64');
  let restore = false;
  let rejected = 0;
  let loaded = 0;
  const tiles = async route => {
    if (restore) { loaded++; await route.fulfill({ contentType: 'image/png', body: image }); }
    else { rejected++; await route.abort('failed'); }
  };
  await page.route(matchTile, tiles);
  try {
    await page.goto(metro.url + '/order/' + orderId, { waitUntil: 'domcontentloaded' });
    await fallback.getByRole('status').filter({ hasText: ar ? /تعذّر تحميل خريطة الشوارع/ : /Street map unavailable/ }).waitFor();
    assert.ok(rejected > 0);
    await marker.waitFor();
    await track.getByText('Handoff meal', { exact: true }).first().waitFor();
    await page.locator('[data-street-tile="unavailable"]').first().waitFor({ state: 'attached' });
    assert.equal(new URL(page.url()).pathname, '/order/' + orderId);
    await page.screenshot({ path: join(output, 'customer-map-offline-' + locale + '.png') });
    restore = true;
    await fallback.getByRole('button').click();
    await page.waitForFunction(() => {
      const tiles = Array.from(document.querySelectorAll('img[data-street-tile="active"]'));
      return tiles.length > 0 && tiles.every(tile => tile.complete && tile.naturalWidth > 0);
    });
    assert.ok(loaded > 0);
    await fallback.waitFor({ state: 'detached' });
    await marker.waitFor();
    assert.equal(new URL(page.url()).pathname, '/order/' + orderId);
    // Both controls must be operable beneath the tracking screen's Back button.
    const tileLevel = () => page.locator('img[data-street-tile="active"]').first().evaluate(tile => Number(new URL(tile.src).pathname.split('/')[1]));
    const initialZoom = await tileLevel();
    for (const [label, level] of [[ar ? 'تكبير الخريطة' : 'Zoom in on map', initialZoom + 1],
      [ar ? 'تصغير الخريطة' : 'Zoom out on map', initialZoom]]) {
      const zoom = page.getByRole('button', { name: label, exact: true });
      const size = await zoom.boundingBox();
      assert.ok(size?.width >= 44 && size.height >= 44);
      await zoom.click();
      await page.waitForFunction(expected => Array.from(document.querySelectorAll('img[data-street-tile="active"]'))
        .some(tile => tile.complete && tile.naturalWidth > 0 && Number(new URL(tile.src).pathname.split('/')[1]) === expected), level);
    }
    const context = page.context();
    const pinPage = await context.newPage();
    try {
      const origin = new URL(page.url()).origin;
      await context.grantPermissions(['geolocation'], { origin });
      await context.setGeolocation({ latitude: 27.9107, longitude: 34.3305, accuracy: 8 });
      restore = false;
      await pinPage.route(matchTile, tiles);
      await pinPage.goto(origin + '/address/add?kind=beach_pin', { waitUntil: 'domcontentloaded' });
      const pinFallback = pinPage.getByTestId('street-map-fallback');
      await pinFallback.getByRole('status').filter({ hasText: ar ? /استخدم موقعك الحالي/ : /Use your current location/ }).waitFor();
      const coordinates = pinPage.getByText((ar ? 'تم تحديد الموقع' : 'Location pinned') + ' (27.9107, 34.3305)', { exact: true });
      // An existing grant should produce a draft even if the street tiles
      // are down. Removing the suggestion must leave the beach pin unset.
      await coordinates.waitFor();
      await pinPage.getByTestId('address-remove-pin').click();
      await coordinates.waitFor({ state: 'detached' });
      assert.ok(await pinPage.getByTestId('address-add-save').isDisabled());
      await context.setGeolocation({ latitude: 27.9107, longitude: 34.3305, accuracy: 8 });
      await pinPage.getByRole('button', { name: ar ? 'استخدم موقعي الحالي' : 'Use my current location' }).click();
      await coordinates.waitFor();
      const pin = pinPage.getByTestId('address-map-pin');
      const frame = pinPage.locator('.pigeon-overlays');
      await frame.scrollIntoViewIfNeeded();
      // The map camera can animate independently of a pin's coordinates.
      // Finish the GPS request before checking whether a background tap edits it.
      await pinPage.getByRole('button', { name: ar ? 'استخدم موقعي الحالي' : 'Use my current location' }).waitFor();
      await pin.waitFor();
      const tap = await frame.evaluate(element => {
        const map = element.getBoundingClientRect();
        const x = map.left + map.width / 4, y = map.top + map.height * 0.65;
        const stack = document.elementsFromPoint(x, y);
        return stack.some(node => node.matches('[data-street-tile="unavailable"]'))
          && !stack.some(node => node.closest('button')) ? { x, y } : null;
      });
      assert.ok(tap, 'Choose a visible failed street tile away from the current pin');
      await pinPage.mouse.click(tap.x, tap.y);
      await pinPage.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.ok(await coordinates.isVisible(), 'A tap on an unavailable tile must preserve the GPS coordinates');
      assert.ok(await pin.isVisible());
      restore = true;
      await pinFallback.getByRole('button').click();
      await pinFallback.waitFor({ state: 'detached' });
      await pin.waitFor();
      await coordinates.waitFor();
    } catch (error) {
      await pinPage.screenshot({ path: join(output, 'customer-map-pin-' + locale + '-failure.png') }).catch(() => {});
      throw error;
    } finally {
      await pinPage.close();
      await context.clearPermissions();
      await context.setGeolocation(null);
      await page.bringToFront();
    }
    console.log('PASS customer map tile outage and retry', locale);
  } finally { await page.unroute(matchTile, tiles); }
}
