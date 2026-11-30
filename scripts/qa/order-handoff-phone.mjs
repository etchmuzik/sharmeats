import { readyAfterLostReply } from './merchant-ticket-readback.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';

export const phoneViewport = { width: 390, height: 844 };
const minimumFontPx = 24;

async function verifyLinkedTicket(page, origin, orderId, shortCode, direction) {
  const target = 'order-' + orderId;
  const ticket = page.locator('#' + target);
  const start = performance.now();
  await page.goto(origin + '/#' + target, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(id => document.activeElement?.id === id, target);
  const code = ticket.locator('.ticket-code');
  assert.equal((await code.innerText()).trim(), shortCode);
  await code.waitFor();
  const navigationMs = Math.round(performance.now() - start);
  const layout = await code.evaluate(element => {
    const box = element.getBoundingClientRect();
    return {
      width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
      fontPx: parseFloat(getComputedStyle(element).fontSize), direction: getComputedStyle(element).direction,
      codeVisible: box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth
        && box.bottom > 0 && box.top < innerHeight,
    };
  });
  assert.equal(layout.codeVisible, true, 'Opening the fragment must bring the ticket code into view');
  assert.equal(layout.direction, direction, 'The focused ticket follows the chosen language');
  assert.equal(layout.width, phoneViewport.width);
  assert.ok(layout.scrollWidth <= layout.width + 1, 'Document width ' + layout.scrollWidth + ' exceeds viewport ' + layout.width);
  assert.ok(layout.fontPx >= minimumFontPx, 'Order code must reflect the enlarged browser text setting');
  return { ticket, layout, navigationMs };
}

async function verifyTouchAction(button) {
  await button.scrollIntoViewIfNeeded();
  const metrics = await button.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return {
      height: bounds.height, fontPx: parseFloat(getComputedStyle(element).fontSize),
      fits: bounds.left >= -1 && bounds.right <= document.documentElement.clientWidth + 1,
    };
  });
  assert.ok(metrics.fits && metrics.height >= 44 && metrics.fontPx >= minimumFontPx,
    'Mobile action must fit with enlarged text and a 44px touch target: ' + JSON.stringify(metrics));
  return metrics;
}

export async function verifyPhoneBoards({ browser, sites, row, openBoard, output, api, responseTimes, checked }) {
  const { customerLocale: locale, browserCheckoutOrderId: id, shortCode } = row;
  const ar = locale === 'ar';
  const profile = { ...phoneViewport, minimumFontPx };
  const [merchant, dispatch] = await Promise.all([
    openBoard(browser, sites.merchant.origin, 'cook', locale, phoneViewport),
    openBoard(browser, sites.ops.origin, 'ops', locale, phoneViewport),
  ]);
  try {
    const [kitchen, ops] = await Promise.all([
      verifyLinkedTicket(merchant.page, sites.merchant.origin, id, shortCode, ar ? 'rtl' : 'ltr'),
      verifyLinkedTicket(dispatch.page, sites.ops.origin, id, shortCode, ar ? 'rtl' : 'ltr'),
    ]);
    for (const [surface, result] of [['merchant', kitchen], ['dispatch', ops]]) {
      responseTimes.push({ locale, surface, viewport: profile, metric: 'deep_link_to_visible_order_ms', ms: result.navigationMs });
    }
    const ready = kitchen.ticket.getByRole('button', { name: ar ? 'الطلب جاهز' : 'Mark ready', exact: true });
    const cancel = ops.ticket.getByRole('button', { name: (ar ? 'إلغاء الطلب ' : 'Cancel order ') + shortCode, exact: true });
    const recovery = kitchen.ticket.getByRole('button', { name: ar ? 'صنف غير متوفر' : 'Item unavailable', exact: true });
    const itemText = await kitchen.ticket.locator('.ticket-items .text-xs').first().evaluate(note => {
      const range = document.createRange();
      range.selectNodeContents(note.querySelector('bdi') ?? note);
      const bounds = range.getBoundingClientRect();
      const style = getComputedStyle(note);
      return {
        fontPx: parseFloat(style.fontSize), lineHeightPx: parseFloat(style.lineHeight),
        textBottom: bounds.bottom, renderedNote: note.innerText,
      };
    });
    const expectedNotes = ar ? 'بدون: Onion\nالصوص لوحده' : 'No: Onion\nSauce on the side';
    assert.ok(itemText.renderedNote.includes(expectedNotes), 'Ingredient removals and requests must appear on separate lines');
    const recoveryBox = await recovery.boundingBox();
    assert.ok(recoveryBox, 'The item recovery action is visible');
    const spacing = { fontPx: itemText.fontPx, lineHeightPx: itemText.lineHeightPx, gapToNextControlPx: recoveryBox.y - itemText.textBottom };
    assert.ok(spacing.lineHeightPx >= 1.25 * spacing.fontPx && spacing.gapToNextControlPx >= -1,
      'Enlarged kitchen notes must fit above the next control: ' + JSON.stringify(spacing));
    const recoveryAction = await verifyTouchAction(recovery);
    const [kitchenAction, dispatchAction] = await Promise.all([verifyTouchAction(ready), verifyTouchAction(cancel)]);
    await Promise.all([
      merchant.page.screenshot({ path: join(output, 'merchant-' + locale + '-phone.png') }),
      dispatch.page.screenshot({ path: join(output, 'dispatch-' + locale + '-phone.png') }),
    ]);
    await cancel.tap();
    const dialog = dispatch.page.getByRole('dialog');
    await dialog.getByText(shortCode, { exact: false }).first().waitFor();
    await dialog.getByRole('button', { name: ar ? 'الاحتفاظ بالطلب' : 'Keep order', exact: true }).tap();
    await dialog.waitFor({ state: 'hidden' });
    const start = performance.now();
    let readback;
    if (ar) {
      readback = await readyAfterLostReply({ page: merchant.page, api, id, ready });
    } else {
      const [response] = await Promise.all([
        merchant.page.waitForResponse(r => r.url() === api.origin + '/rest/v1/rpc/advance_order_status'
          && r.request().postDataJSON()?.p_new_status === 'ready'),
        ready.tap(),
      ]);
      assert.ok(response.ok());
    }
    await Promise.all([
      ['merchant', merchant.page.locator('#queue-ready #order-' + id).getByText(shortCode, { exact: true })],
      ['dispatch', ops.ticket.getByText(ar ? 'جاهز' : 'Ready', { exact: true })],
    ].map(async ([surface, target]) => {
      await target.waitFor();
      responseTimes.push({ locale, surface, viewport: profile, metric: ar ? 'mark_ready_with_interrupted_readback_ms' : 'mark_ready_to_visible_update_ms', ms: Math.round(performance.now() - start) });
    }));
    checked.push({ locale, orderId: id, viewport: profile, ...(readback && { readyReadback: readback }), merchantAction: 'ready', dispatchObserved: 'ready',
      dispatchKeptOrder: true, merchantLayout: kitchen.layout, dispatchLayout: ops.layout, kitchenAction, dispatchAction, recoveryAction, kitchenNotes: spacing });
    console.log('PASS mobile merchant and dispatch', locale, '390px viewport, 24px minimum fonts, deep links, touch and ready handoff');
  } catch (error) {
    await Promise.allSettled([
      merchant.page.screenshot({ path: join(output, 'merchant-' + locale + '-phone-failure.png') }),
      dispatch.page.screenshot({ path: join(output, 'dispatch-' + locale + '-phone-failure.png') }),
    ]);
    throw error;
  } finally { await Promise.all([merchant.ctx.close(), dispatch.ctx.close()]); }
}
