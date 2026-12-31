import { assert, assertEquals } from 'jsr:@std/assert';
import { noticeCopy, resolveCopy, SUPPORTED_LOCALES } from './copy.ts';
import { alertPresentation, DELIVERY_NOTICE_EVENTS } from './deliveryNotice.ts';
import { recipientsAfterPrefs } from './prefs.ts';
import { sendRetryAttempts, type RetryAttempt } from './retry.ts';

Deno.test('a muted order feed keeps only actionable requests and the approaching driver', () => {
  const optedOut = [{ user_id: 'u', transactional: false }];
  for (const event of ['order_item_decision', 'customer_handoff_request', 'merchant_handoff_request', 'driver_handoff_update', 'order_out_for_delivery']) {
    assert(DELIVERY_NOTICE_EVENTS.has(event));
    assertEquals(recipientsAfterPrefs(event, ['u'], optedOut), ['u']);
  }
  for (const event of ['driver_assigned', 'order_ready', 'order_picked_up', 'order_accepted', 'order_delivered']) {
    assertEquals(recipientsAfterPrefs(event, ['u'], optedOut), []);
  }
});

Deno.test('reply copy shows the Egyptian deadline in all supported languages', () => {
  for (const locale of SUPPORTED_LOCALES) {
    for (const event of ['order_item_decision', 'customer_handoff_request', 'merchant_handoff_request']) {
      const copy = noticeCopy(event, locale, null, '2026-12-13T17:45:00Z');
      assert(copy.body.includes(locale === 'ar' ? '١٩:٤٥' : '19:45'));
      assertEquals(noticeCopy(event, locale, null, 'bad'), resolveCopy(event, locale, null));
    }
    assertEquals(noticeCopy('driver_handoff_update', locale, null, '2026-12-13T17:45:00Z'),
      resolveCopy('driver_handoff_update', locale, null));
  }
});

Deno.test('live replies expire with the case and stale requests never reach the provider', async () => {
  const expiresAt = new Date(Date.now() + 120000).toISOString();
  const attempt: RetryAttempt = {
    event: 'customer_handoff_request', messageId: 'message', attemptId: 'current', attemptNo: 1,
    orderId: 'order', route: '/order/order', recipientUserId: 'u', token: 'ExpoPushToken[test]',
    vertical: null, customTitle: null, customBody: null, expiresAt,
  };
  const payloads: Record<string, unknown>[] = [];
  const outcomes = new Map<string,string>();
  await sendRetryAttempts([attempt, { ...attempt, attemptId: 'expired', expiresAt: new Date(0).toISOString() }], {
    localeByUser: new Map([['u', 'ar']]),
    fetchImpl: (_, init) => {
      payloads.push(...JSON.parse(String(init?.body)));
      return Promise.resolve(Response.json({data: [{status:'ok',id:'ticket'}]}));
    },
    settleAttempt: result => {
      outcomes.set(result.attemptId,result.status);
      return Promise.resolve();
    },
  });
  assertEquals(payloads.length,1);
  assertEquals(payloads[0].priority,'high');
  assertEquals(payloads[0].expiration,Math.floor(Date.parse(expiresAt)/1000));
  assertEquals(payloads[0].body,noticeCopy(attempt.event,'ar',null,expiresAt).body);
  assertEquals(outcomes.get('expired'),'permanent_failed');
  assertEquals(outcomes.get('current'),'expo_accepted');
});

Deno.test('assignment, collection and travel to the customer have distinct lock-screen titles', () => {
  for (const locale of SUPPORTED_LOCALES) {
    for (const vertical of ['food', 'pharmacy', 'grocery', 'other']) {
      const titles = ['driver_assigned', 'order_picked_up', 'order_out_for_delivery']
        .map(event => resolveCopy(event, locale, vertical).title);
      assertEquals(new Set(titles).size, 3);
      if (locale === 'en') assertEquals(titles, ['Driver assigned', 'Order picked up', 'Out for delivery']);
    }
  }
});

Deno.test('operational alerts use the matching Android channel even when customer progress is muted', () => {
  for (const [channelId, events] of [
    ['orders', ['order_placed_merchant', 'merchant_handoff_request', 'merchant_ticket_update']],
    ['offers', ['new_offer', 'driver_pickup_update', 'driver_handoff_update', 'courier_offer', 'courier_cancelled_driver']],
    ['default', ['customer_handoff_request', 'order_item_decision', 'courier_accepted', 'courier_problem', 'courier_cancelled']],
  ] as const) {
    for (const event of events) {
      assertEquals(alertPresentation(event), { channelId, priority: 'high' });
      assertEquals(recipientsAfterPrefs(event, ['staff'], [{ user_id: 'staff', transactional: false }]), ['staff']);
    }
  }
  for (const event of ['campaign', 'order_ready', 'new_message']) assertEquals(alertPresentation(event), {});
});
