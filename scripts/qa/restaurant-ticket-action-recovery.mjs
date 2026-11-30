import assert from 'node:assert/strict';

/** Commit one normal kitchen action. Drop that response and hold signed order
 * reads on this tablet until it has shown the actual recovery state. */
export async function prepareAfterLostReply({ page, metro, api, order, locale, prepare, read }) {
  const ar = locale === 'ar';
  const id = order.id;
  const url = api.origin + '/rest/v1/rpc/advance_order_status';
  const orders = route => route.origin === api.origin && route.pathname === '/rest/v1/orders';
  let blocked = false;
  let writes = 0;
  let missedReads = 0;
  let committed = false;
  const drop = async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON();
    if (body.p_order_id !== id || body.p_new_status !== 'preparing') return route.fallback();
    writes++;
    const response = await route.fetch();
    committed = response.ok();
    blocked = true;
    await route.abort('failed');
  };
  const outage = async route => {
    if (!blocked || route.request().method() !== 'GET') return route.fallback();
    missedReads++;
    await route.abort('internetdisconnected');
  };
  await page.route(orders, outage);
  await page.route(url, drop);
  try {
    let action = prepare;
    if (!ar) {
      await page.getByTestId('kitchen-queue-kitchen-' + id).getByRole('button', { name: /^Open order / }).click();
      action = page.getByTestId('kitchen-detail-' + id).getByRole('button', { name: 'Start preparing for order ' + order.short_code, exact: true });
    }
    await action.click();
    const warning = page.getByTestId('kitchen-status-recovery-' + id).filter({ visible: true });
    const check = warning.getByRole('button', { name: ar ? 'تحقق من حالة الطلب' : 'Check ticket status', exact: true });
    await check.waitFor();
    await page.waitForFunction(id => [...document.querySelectorAll('[data-testid="kitchen-status-recovery-' + id + '"] [role="button"]')]
      .some(button => button.getClientRects().length && button.getAttribute('aria-disabled') !== 'true'), id);
    assert.ok(committed && missedReads > 0);
    assert.equal((await read()).status, 'preparing');
    assert.ok(!await action.isVisible() || await action.isDisabled());
    if (!ar) {
      await page.goBack();
      await page.waitForURL(loc => loc.pathname === '/home');
      // Home retains the ticket and the same unresolved action while the fresh
      // queue read fails. A second tap can only check the committed state.
      await check.waitFor();
    } else {
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
    }
    const stale = page.getByText(ar ? /تعذّر تحديث قائمة المطبخ/ : /The kitchen queue could not refresh/);
    await stale.waitFor();
    assert.equal(writes, 1);
    blocked = false;
    // A real browser network transition exercises both automatic read-only
    // ticket reconciliation and queue refresh. No state transition is replayed.
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await warning.waitFor({ state: 'hidden' });
    await stale.waitFor({ state: 'hidden' });
    await page.getByTestId('kitchen-queue-kitchen-' + id).getByRole('button', {
      name: (ar ? 'تحديد كجاهز للطلب ' : 'Mark ready for order ') + order.short_code, exact: true,
    }).waitFor();
    assert.equal(new URL(page.url()).origin, metro.url);
    assert.equal(writes, 1);
    return { source: ar ? 'queue' : 'detail', committed, writes, missedReads, queuesRestoredOnReconnect: true };
  } finally {
    blocked = false;
    await page.context().setOffline(false);
    await page.unroute(orders, outage);
    await page.unroute(url, drop);
  }
}
