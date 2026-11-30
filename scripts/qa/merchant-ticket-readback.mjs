import assert from 'node:assert/strict';

// Drop the manager's successful ready response and temporarily interrupt that
// browser's queue reads. Other roles keep observing the actual signed order.
export async function readyAfterLostReply({ page, api, id, ready }) {
  const rpc = api.origin + '/rest/v1/rpc/advance_order_status';
  const orders = url => url.origin === api.origin && url.pathname === '/rest/v1/orders';
  let committed = false;
  let writes = 0;
  let hold = false;
  let missedReads = 0;
  const interceptWrite = async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    if (body.p_new_status !== 'ready' || body.p_order_id !== id) return route.fallback();
    writes++;
    hold = true;
    const accepted = await route.fetch();
    committed = accepted.ok();
    await route.abort('failed');
  };
  const interceptRead = async route => {
    if (!hold || route.request().method() !== 'GET') return route.fallback();
    missedReads++;
    await route.abort('failed');
  };
  await page.route(orders, interceptRead);
  await page.route(rpc, interceptWrite);
  try {
    await ready.tap();
    const card = page.locator('#order-' + id);
    const check = card.getByRole('button', { name: 'تحقق من حالة الطلب', exact: true });
    await check.waitFor();
    // Wait for the failed read to finish before allowing the operator's read-only recovery.
    await page.waitForFunction(id => {
      const buttons = document.getElementById('order-' + id)?.querySelectorAll('button');
      return [...(buttons ?? [])].some(button => button.textContent.trim() === 'تحقق من حالة الطلب' && !button.disabled);
    }, id);
    assert.ok(committed);
    assert.ok(missedReads > 0);
    assert.ok(!await ready.isVisible() || !await ready.isEnabled());
    hold = false;
    await check.tap();
    await check.waitFor({ state: 'detached' });
    await page.locator('#queue-ready #order-' + id).waitFor();
    assert.equal(writes, 1);
    return { committed, writes, missedReads };
  } finally {
    hold = false;
    await page.unroute(rpc, interceptWrite);
    await page.unroute(orders, interceptRead);
  }
}
