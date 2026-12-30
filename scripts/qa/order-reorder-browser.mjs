import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openPreservedReceipt } from './customer-preserved-receipt.mjs';

const storage = '@sharmeats:cart:v1';

async function cartWith(page, size) {
  await page.waitForFunction(({ storage, size }) => JSON.parse(localStorage.getItem(storage) ?? 'null')?.lines?.length === size, { storage, size });
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)), storage);
}

function basketPrice(cart) {
  return cart.lines.reduce((sum, line) => sum + line.quantity *
    (line.basePriceEgp + line.modifierChoices.reduce((extra, option) => extra + option.priceDeltaEgp, 0)), 0);
}

export async function verifyReorder({ page, metro, row, output, api, buyer, receiptKey }) {
  const id = row.browserCheckoutOrderId, locale = row.customerLocale;
  const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
  assert.match(receiptKey, /^[0-9a-f-]{36}$/i, 'The staged receipt has a real checkout key');
  const report = { locale, receipt: id, stage: 'save paid order' };
  const action = key => page.getByRole('button', { name: labels[key], exact: true });
  const visit = path => page.goto(metro.url + path, { waitUntil: 'domcontentloaded' });
  let placements = 0, menuReads = 0;
  const count = request => {
    if (request.method() !== 'POST') return;
    if (request.url() === api.origin + '/rest/v1/rpc/place_order') placements++;
    if (request.url() === api.origin + '/rest/v1/rpc/prepare_cart') menuReads++;
  };
  page.on('request', count);
  try {
    const name = 'QA ' + row.shortCode;
    await page.getByRole('textbox', { name: labels['order.saveOrderTitle'] }).fill(name);
    await action('order.saveOrderCta').click();
    await action('order.saveOrderCta').waitFor({ state: 'hidden' });

    report.stage = 'history to empty cart';
    await visit('/orders');
    // A new browser isolates local storage, but the earlier cancellation exercise
    // can leave a one-line draft on this account if its debounced sync completed.
    const [saved] = await buyer('customer_carts', { select: 'restaurant_id,items' });
    report.savedLines = saved?.items.length ?? 0;
    const reorder = page.getByTestId('reorder-' + id);
    await reorder.click();
    await page.waitForURL(url => url.pathname === '/cart');
    const original = await cartWith(page, 2);
    assert.equal(basketPrice(original), row.subtotalEgp);
    if (report.savedLines === 1) {
      report.stage = 'keep reordered cart over saved cancellation draft';
      assert.equal(saved.restaurant_id, original.restaurantId);
      assert.equal(saved.items[0].item_id, original.lines[0].itemId);
      assert.equal(saved.items[0].quantity, 2);
      const title = page.getByText(labels['cart.conflictTitle'], { exact: true });
      await title.waitFor();
      await page.getByText(labels['cart.conflictSameRestaurant'].replace('{name}', original.restaurantName), { exact: true }).waitFor();
      await action('cart.conflictUseSaved').waitFor();
      await action('cart.conflictKeepThis').click();
      await title.waitFor({ state: 'hidden' });
      assert.deepEqual(await cartWith(page, 2), original, 'Keeping this device must preserve the full reordered cart');
      report.keptThisDevice = true;
    }
    report.stage = 'remove first reordered line';
    await page.getByTestId('cart-remove-' + original.lines[0].lineId).click();
    const edited = await cartWith(page, 1);
    assert.deepEqual(edited.lines, original.lines.slice(1), 'Only the selected line may be removed');

    report.stage = 'keep edited cart';
    await visit('/orders');
    await reorder.click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: labels['orders.reorderKeep'] }).click();
    assert.deepEqual(await cartWith(page, 1), edited, 'Cancelling in history retains the edited recipe and line id');

    report.stage = 'confirm saved order after rechecking';
    await visit('/home');
    const readsBefore = menuReads;
    await page.getByRole('button', { name, exact: true }).click();
    await dialog.getByText(labels['orders.reorderSameKitchen'], { exact: true }).waitFor();
    await page.screenshot({ path: join(output, 'reorder-cart-review-' + locale + '.png') });
    await dialog.getByRole('button', { name: labels['orders.reorderReplace'] }).click();
    await page.waitForURL(url => url.pathname === '/cart');
    const restored = await cartWith(page, 2);
    assert.equal(basketPrice(restored), row.subtotalEgp);
    assert.deepEqual(restored.lines.map(l => [l.itemId, l.quantity, l.notes, l.modifierChoices]),
      original.lines.map(l => [l.itemId, l.quantity, l.notes, l.modifierChoices]));
    assert.equal(menuReads - readsBefore, 2, 'Both the review and the final confirmation read the signed menu');

    report.stage = 'recover earlier checkout without placing again';
    // A legacy key is recoverable but cannot silently retire the reordered basket.
    await page.evaluate(({ storage, cart, key }) => localStorage.setItem(storage, JSON.stringify({ ...cart, checkoutKey: key, checkoutSnapshot: null })),
      { storage, cart: restored, key: receiptKey });
    await visit('/orders');
    await reorder.click();
    await dialog.getByRole('button', { name: labels['orders.reorderReviewCheckout'] }).click();
    await page.waitForURL(url => url.pathname === '/checkout');
    assert.equal((await cartWith(page, 2)).checkoutKey, receiptKey);
    await action('checkout.findReceipt').click();
    await openPreservedReceipt(page, labels, restored);
    await page.waitForURL(url => url.pathname === '/order/' + id);
    await page.getByTestId('order-tracking-screen').waitFor();
    assert.equal(placements, 0);
    Object.assign(report, { stage: 'passed', keptLines: edited.lines.length, restoredSubtotalEgp: basketPrice(restored),
      savedOrderMenuChecks: menuReads - readsBefore, recoveredOriginalReceipt: true, placementRequests: placements });
  } finally {
    page.off('request', count);
    writeFileSync(join(output, 'reorder-cart-' + locale + '.json'), JSON.stringify(report, null, 2));
  }
}
