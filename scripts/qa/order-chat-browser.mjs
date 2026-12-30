// Order chat on the real app and dashboard pages, against the disposable local API.
// The other person writes through their own signed-in API session.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function person(api, fixture, role) {
  assert.equal(api.origin, 'http://127.0.0.1:54321');
  const { email, password } = fixture.users[role];
  async function call(path, body, token) {
    const response = await fetch(api.origin + path, { method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15000),
      headers: { apikey: fixture.anonKey, Authorization: 'Bearer ' + (token ?? fixture.anonKey), 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.ok(response.ok, role + ' ' + path.split('?')[0] + ' HTTP ' + response.status);
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  const { access_token: token } = await call('/auth/v1/token?grant_type=password', { email, password });
  return {
    send: (order, body) => call('/rest/v1/rpc/send_order_message', { p_order_id: order, p_body: body }, token),
    read: order => call('/rest/v1/rpc/mark_order_thread_read', { p_order_id: order }, token),
    copies: async (order, body) => (await call('/rest/v1/order_messages?' + new URLSearchParams({ select: 'body', order_id: 'eq.' + order }), null, token)).filter(row => row.body === body).length,
  };
}

/** Lets the server store one send and then loses its answer. */
async function loseOneAnswer(page, api) {
  let lost = false;
  await page.route(api.origin + '/rest/v1/rpc/send_order_message', async route => {
    if (lost || route.request().method() !== 'POST') return route.continue();
    lost = true;
    assert.ok((await route.fetch()).ok(), 'Message stored before its answer is lost');
    return route.abort('failed');
  });
  return () => lost;
}

/** The phone chat screen, already open on this order. */
export async function verifyPhoneChat({ page, api, fixture, role, result, output, responseTimes }) {
  const { locale, orderId } = result;
  const ar = locale === 'ar';
  const other = await person(api, fixture, role === 'customer' ? 'cook' : 'customer_' + locale);
  const composer = page.getByRole('textbox', { name: ar ? 'اكتب رسالة…' : 'Type a message…', exact: true });
  const sendButton = page.getByRole('button', { name: role === 'customer' ? (ar ? 'إرسال' : 'Send') : (ar ? 'إرسال رسالة' : 'Send message'), exact: true });
  const shown = async (body, timeout = 60000) => {
    await page.getByText(body, { exact: true }).first().waitFor({ timeout });
    assert.equal(await page.getByText(body, { exact: true }).count(), 1, 'Shown once');
  };

  const live = (ar ? 'رسالة مباشرة إلى ' : 'Live message to ') + role;
  const start = performance.now();
  await other.send(orderId, live);
  await shown(live, 10000);
  responseTimes.push({ role, locale, metric: 'chat_message_sent_to_visible_ms', ms: Math.round(performance.now() - start) });

  const reply = (ar ? 'رد مرة واحدة من ' : 'One reply from ') + role;
  const lost = await loseOneAnswer(page, api);
  await composer.fill(reply);
  await sendButton.click();
  while (!lost()) await delay(50);
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some(input => !input.disabled && input.value));
  await sendButton.click();
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].every(input => !input.value));
  await shown(reply);
  assert.equal(await other.copies(orderId, reply), 1, 'A repeated send is stored once');

  const missed = (ar ? 'أُرسلت بدون اتصال إلى ' : 'Sent while offline to ') + role;
  await page.context().setOffline(true);
  await other.send(orderId, missed);
  await delay(1500);
  await page.context().setOffline(false);
  await shown(missed);
  await page.screenshot({ path: join(output, `chat-${role}-${locale}.png`) });
  await page.reload({ waitUntil: 'domcontentloaded' });
  for (const body of [live, reply, missed]) await shown(body);
  console.log('PASS live chat, lost answer, lost connection and reopening', role, locale);
}

/** The restaurant dashboard: a waiting ticket, and an order that has already finished. */
export async function verifyMerchantChat({ browser, origin, openBoard, api, fixture, output, rows, finished }) {
  const cook = await person(api, fixture, 'cook');
  // Earlier checks left messages on the finished orders. Start with none waiting.
  for (const { deliveredOrderId } of finished) await cook.read(deliveredOrderId);
  for (const { customerLocale: locale, browserCheckoutOrderId: orderId } of rows) {
    const ar = locale === 'ar';
    const t = (en, arabic) => ar ? arabic : en;
    const customer = await person(api, fixture, 'customer_' + locale);
    const finishedId = finished.find(row => row.customerLocale === locale).deliveredOrderId;
    const { ctx, page } = await openBoard(browser, origin, 'cook', locale, { width: 390, height: 844 });
    try {
      await page.goto(origin + '/#order-' + orderId, { waitUntil: 'domcontentloaded' });
      const ticket = page.locator('#order-' + orderId);
      const open = ticket.getByRole('button', { name: t('Messages', 'الرسائل') });
      await open.waitFor();
      const question = t('Can you add cutlery?', 'ممكن تضيفوا أدوات مائدة؟');
      await customer.send(orderId, question);
      await open.locator('b').waitFor();
      await ticket.screenshot({ path: join(output, `chat-dashboard-ticket-${locale}.png`) });
      await open.click();
      await ticket.getByText(question, { exact: true }).waitFor();
      const second = t('Two sets, please.', 'طقمين لو سمحت.');
      await customer.send(orderId, second);
      await ticket.getByText(second, { exact: true }).waitFor({ timeout: 10000 });

      const reply = t('Yes, added.', 'نعم، تمت الإضافة.');
      const lost = await loseOneAnswer(page, api);
      await ticket.getByRole('textbox', { name: t('Write a message', 'اكتب رسالة') }).fill(reply);
      const send = ticket.getByRole('button', { name: t('Send', 'إرسال'), exact: true });
      await send.click();
      await ticket.getByRole('alert').waitFor();
      assert.ok(lost());
      await send.click();
      await ticket.locator('.order-chat-row.mine').getByText(reply, { exact: true }).waitFor();
      assert.equal(await customer.copies(orderId, reply), 1, 'A repeated send is stored once');
      await ticket.screenshot({ path: join(output, `chat-dashboard-open-${locale}.png`) });
      await ticket.locator('.order-chat-head').getByRole('button').click();
      await open.waitFor();
      assert.equal(await open.locator('b').count(), 0, 'Reading clears the count');

      const later = t('One bag was missing.', 'كان فيه كيس ناقص.');
      await customer.send(finishedId, later);
      const strip = page.getByRole('region', { name: t('Messages about finished orders', 'رسائل عن طلبات منتهية') });
      await strip.locator('.ticket-chat').click();
      await strip.getByText(later, { exact: true }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), 'Chat fits a phone');
      await page.screenshot({ path: join(output, `chat-dashboard-finished-${locale}.png`) });
      console.log('PASS dashboard chat on a waiting ticket and a finished order', locale);
    } catch (error) {
      await page.screenshot({ path: join(output, `chat-dashboard-${locale}-failure.png`) }).catch(() => {});
      throw error;
    } finally { await ctx.close(); }
  }
}
