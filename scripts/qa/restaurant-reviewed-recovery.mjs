import assert from 'node:assert/strict';
import { join } from 'node:path';

// The same catalog item appears twice with different recipes. Confirm the
// selected immutable line, the proposed outcome and the single committed write.
export async function verifyKitchenReviewedRequest({ page, fixture, locale, id, buyer, output }) {
  const ar = locale === 'ar';
  const card = page.getByTestId('kitchen-item-recovery-' + id);
  const send = card.getByTestId('kitchen-send-item-decision');
  const endpoint = name => fixture.url.replace(/\/$/, '') + '/rest/v1/rpc/' + name;
  const previewUrl = endpoint('preview_order_item_recovery');
  const submitUrl = endpoint('propose_reviewed_order_item_recovery');
  const readUrl = endpoint('get_order_item_recovery');
  const readOrder = async () => (await buyer('orders?select=items,item_recovery_id&id=eq.' + id))[0];
  const original = await readOrder();
  const alternative = 'e2e10000-0000-4000-8000-000000000022';
  assert.equal(original.items.length, 2);
  assert.equal(original.items[0].itemId, original.items[1].itemId);
  assert.equal(original.items[1].notes, 'Sauce separately');
  const previewAfter = async (action, expectedIndex, candidate) => {
    const [reply] = await Promise.all([page.waitForResponse(r => r.url() === previewUrl &&
      r.request().postDataJSON()?.p_line_index === expectedIndex && r.request().postDataJSON()?.p_replacement_id === candidate), action()]);
    assert.ok(reply.ok());
    const preview = await reply.json();
    assert.equal(preview.order_id, id);
    assert.deepEqual(preview.original_line, original.items[expectedIndex]);
    return preview;
  };
  await page.getByRole('button', { name: ar ? 'صنف غير متوفر' : 'Item unavailable', exact: true }).click();
  await card.getByTestId('kitchen-recovery-line-1').waitFor();
  assert.match(await card.getByTestId('kitchen-recovery-line-1').innerText(), /Sauce separately/);
  assert.ok(await send.isDisabled());
  await card.getByTestId('kitchen-recovery-line-1').click();
  const search = card.getByRole('textbox', { name: ar ? 'ابحث عن بديل' : 'Find a replacement' });
  await search.fill('Plain foul');
  const candidate = card.getByRole('button', { name: /^Plain foul ·/ });
  const denied = await previewAfter(() => candidate.click(), 1, alternative);
  assert.equal(denied.mode, 'cancel_reorder'); assert.notEqual(denied.reason, 'cancel_requested');
  await card.getByText(ar ? /اختر صنفًا آخر/ : /Choose another dish/).waitFor();
  assert.ok(await send.isDisabled());
  assert.equal((await readOrder()).item_recovery_id, null);
  let accepted;
  if (ar) {
    await card.getByTestId('kitchen-recovery-line-0').click();
    accepted = await previewAfter(() => candidate.click(), 0, alternative);
    assert.equal(accepted.reason, 'can_replace');
  } else {
    accepted = await previewAfter(() => card.getByRole('button', { name: 'No replacement · ask to cancel', exact: true }).click(), 1, null);
    assert.equal(accepted.reason, 'cancel_requested');
  }
  const report = { rejectedReason: denied.reason, approvedReason: accepted.reason, lineIndex: accepted.line_index,
    writes: 0, missedReads: 0, checkedReads: 0 };
  let committed, transportError, blockReads = true;
  const observe = async route => {
    if (!committed) return route.continue();
    if (blockReads) { report.missedReads++; return route.abort('internetdisconnected'); }
    report.checkedReads++; return route.continue();
  };
  const drop = async route => {
    try {
      report.writes++;
      const payload = route.request().postDataJSON();
      assert.deepEqual(payload.p_expected_preview, accepted);
      const response = await route.fetch({ maxRedirects: 0 });
      assert.equal(response.status(), 200);
      committed = await response.json();
      assert.equal(committed.order_id, id);
      assert.deepEqual(committed.original_line, original.items[accepted.line_index]);
      assert.equal(committed.mode, accepted.mode);
    } catch (error) { transportError = error; }
    await route.abort('failed');
  };
  await page.route(readUrl, observe);
  await page.route(submitUrl, drop);
  try {
    await send.click();
    await card.getByRole('button', { name: ar ? 'تحقق من الطلب' : 'Check request', exact: true }).waitFor();
    if (transportError) throw transportError;
    assert.ok(committed && report.missedReads >= 1 && await send.count() === 0);
    assert.equal(await page.getByRole('button', { name: ar ? /^تحديد كجاهز للطلب / : /^Mark ready for order / }).count(), 0);
    blockReads = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await card.getByText(ar ? /ننتظر قرار العميل/ : /Waiting for the customer/).waitFor();
    await card.getByText(ar ? /آخر موعد للقرار/ : /Decision deadline/).waitFor();
    assert.equal((await readOrder()).item_recovery_id, committed.id);
    assert.ok(report.checkedReads > 0); assert.equal(report.writes, 1);
    await card.screenshot({ path: join(output, 'restaurant-reviewed-request-' + locale + '.png') });
    return { proposal: committed, report };
  } finally {
    await page.unroute(submitUrl, drop); await page.unroute(readUrl, observe);
  }
}
