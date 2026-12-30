import assert from 'node:assert/strict';

// A legacy key identifies a receipt, but cannot prove that the basket still
// matches it. Check the durable cart before navigating to the recovered order.
export async function openPreservedReceipt(page, labels, basket) {
  const dialog = page.getByRole('alertdialog');
  await dialog.getByText(labels['checkout.recoveredDraft'], { exact: true }).waitFor();
  const storage = '@sharmeats:cart:v1';
  await page.waitForFunction(key => {
    const cart = JSON.parse(localStorage.getItem(key));
    return cart?.checkoutKey === null && cart.checkoutSnapshot === null;
  }, storage);
  const draft = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), storage);
  assert.equal(draft.restaurantId, basket.restaurantId);
  assert.deepEqual(draft.lines, basket.lines, 'Recovering the receipt must keep the current basket intact');
  await dialog.getByRole('button', { name: labels['checkout.viewReceipt'], exact: true }).click();
}
