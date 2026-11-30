import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export async function verifyOrderSupport({ page, api, orderId, locale }) {
  assert.ok(['ar', 'en'].includes(locale));
  const labels = JSON.parse(readFileSync(new URL('../../apps/customer/src/i18n/locales/' + locale + '.json', import.meta.url)));
  await page.getByRole('button', { name: labels['order.getHelp'], exact: true }).last().click();
  await page.waitForURL(url => url.pathname === '/help' && url.searchParams.get('orderId') === orderId);
  const reason = page.getByRole('radio', { name: labels['orderHelp.food_safety'], exact: true });
  await reason.click();
  const details = page.getByRole('textbox', { name: labels['orderHelp.details'], exact: true });
  await details.fill('QA: Please review the sealed meal.');
  assert.equal(await details.evaluate(el => getComputedStyle(el).textAlign), locale === 'ar' ? 'right' : 'left');
  const submit = page.getByRole('button', { name: labels['orderHelp.send'], exact: true });
  const url = api.origin + '/rest/v1/rpc/post_order_support_report';
  let accepted;
  let firstKey;
  // Deliver the first request to local Postgres, then drop its HTTP response.
  await page.route(url, async route => {
    firstKey = route.request().postDataJSON().p_request_id;
    const committed = await route.fetch();
    assert.equal(committed.status(), 200);
    accepted = await committed.json();
    await route.abort('failed');
  }, { times: 1 });
  await submit.click();
  await page.getByText(labels['orderHelp.sendError'], { exact: true }).waitFor();
  assert.equal(await details.inputValue(), 'QA: Please review the sealed meal.');
  const [retried] = await Promise.all([
    page.waitForResponse(r => r.url() === url && r.request().method() === 'POST'),
    submit.click(),
  ]);
  const receipt = await retried.json();
  assert.equal(retried.status(), 200);
  assert.equal(retried.request().postDataJSON().p_request_id, firstKey);
  assert.equal(receipt.id, accepted.id);
  assert.equal(receipt.case_id, accepted.case_id);
  await page.waitForURL(loc => loc.pathname === '/support' && loc.searchParams.get('caseId') === receipt.case_id);
  const sent = page.getByText(receipt.body, { exact: true });
  await sent.waitFor();
  assert.equal(await sent.count(), 1);
  assert.equal(await page.getByText(/General fixture/).count(),0);
  const followup = page.getByRole('textbox', { name: labels['support.placeholder'], exact: true });
  await followup.fill('QA: Packaging details added.');
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === url && r.request().method() === 'POST'),
    page.getByRole('button', { name: labels['chat.send'], exact: true }).click(),
  ]);
  const second = await response.json();
  assert.equal(response.status(), 200);
  assert.equal(second.case_id, receipt.case_id);
  assert.notEqual(second.id, receipt.id);
  await page.goBack();
  await page.waitForURL(loc => loc.pathname === '/order/' + orderId);
  await page.getByTestId('order-tracking-screen').waitFor();
  const origin = new URL(page.url()).origin;
  await page.getByRole('button', { name: labels['order.getHelp'], exact: true }).last().click();
  const openThread = page.getByRole('button').filter({hasText:labels['orderHelp.conversation']}).filter({hasText:labels['orderHelp.food_safety']});
  await openThread.click();
  await page.waitForURL(loc => loc.pathname === '/support/case/' + receipt.case_id);
  await page.getByText(second.body, {exact:true}).waitFor();
  assert.equal(await page.getByText(/General fixture/).count(),0);
  // Open the push destination in a fresh JS document with the customer's stored session.
  const cold = await page.context().newPage();
  let caseLinkMs;
  try {
    const started = performance.now();
    await cold.goto(origin + '/support/case/' + receipt.case_id, { waitUntil: 'domcontentloaded' });
    const lastMessage = cold.getByText(second.body, { exact: true });
    await lastMessage.waitFor();
    caseLinkMs = Math.round(performance.now() - started);
    assert.equal(await lastMessage.count(), 1);
    assert.equal(await cold.getByText(receipt.body, { exact: true }).count(), 1);
    assert.equal(await cold.getByText(/General fixture/).count(), 0);
    assert.equal(new URL(cold.url()).pathname, '/support/case/' + receipt.case_id);
  } finally {
    await cold.close();
  }
  await page.goto(origin+'/support');
  await page.getByText(/General fixture/).first().waitFor();
  assert.equal(await page.getByText(second.body,{exact:true}).count(),0);
  await page.goto(origin+'/order/'+orderId);
  await page.getByTestId('order-tracking-screen').waitFor();
  return caseLinkMs;
}
