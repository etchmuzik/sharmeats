import { assertEquals } from 'jsr:@std/assert';
import { sendNotificationTest } from './notificationTest.ts';

const request = '0882e84a-adf4-4159-b5ca-924e04175a8f';
const device = { token: 'ExpoPushToken[fixture]', app_surface: 'customer', locale: 'en' };

Deno.test('test sends a single private, localized notification on the actual Android channel', async () => {
  for (const [app, channel, locale, title] of [
    ['customer', 'default', 'ar-EG', 'إشعار تجريبي'],
    ['driver', 'offers', 'en', 'Test notification'],
    ['restaurant', 'orders', 'de', 'Testbenachrichtigung'],
    ['customer', 'default', 'it', 'Notifica di prova'],
    ['customer', 'default', 'ru', 'Проверка уведомлений'],
  ]) {
    const payloads: unknown[] = [];
    const result = await sendNotificationTest(request, id => {
      assertEquals(id, request);
      return Promise.resolve({ ...device, app_surface: app, locale });
    }, (_url, options) => {
      payloads.push(JSON.parse(String(options?.body)));
      return Promise.resolve(Response.json({ data: [{ status: 'ok', id: 'test-ticket' }] }));
    });
    assertEquals(result.status, 200);
    assertEquals(payloads.length, 1);
    const [rows] = payloads as Record<string,unknown>[][];
    assertEquals(rows.length, 1);
    const { body, ...rest } = rows[0];
    assertEquals(typeof body, 'string');
    assertEquals(rest, { to: device.token, title, data: { event: 'notification_test' },
      channelId: channel, priority: 'high', sound: 'default', ttl: 30 });
  }
});

Deno.test('invalid, expired, consumed or mismatched test identities never contact Expo', async () => {
  let sends = 0;
  const send = () => { sends++; return Promise.resolve(new Response()); };
  const invalid = await sendNotificationTest('anything', () => Promise.resolve(device), send);
  assertEquals(invalid.status, 400);
  for (const row of [null, { ...device, token: 'bad' }, { ...device, app_surface: 'unknown' }]) {
    const result = await sendNotificationTest(request, () => Promise.resolve(row), send);
    assertEquals(result.status, row ? 422 : 200);
  }
  assertEquals(sends, 0);
});

Deno.test('provider errors and lost responses never retry, claim success or return token details', async () => {
  for (const reply of [new Response('', { status: 429 }), Response.json({ data: [{ status: 'error' }] }),
    Response.json({ data: [{ status: 'ok' }] }), null]) {
    let sends = 0;
    const result = await sendNotificationTest(request, () => Promise.resolve(device), () => {
      sends++;
      return reply ? Promise.resolve(reply) : Promise.reject(new Error(device.token));
    });
    assertEquals(sends, 1);
    assertEquals(result.ok, false);
    assertEquals((await result.text()).includes(device.token), false);
  }
});
