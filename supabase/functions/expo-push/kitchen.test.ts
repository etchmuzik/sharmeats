import { assert, assertEquals } from 'jsr:@std/assert';
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { COPY, resolveCopy, SUPPORTED_LOCALES } from './copy.ts';
import { DELIVERY_NOTICE_EVENTS } from './deliveryNotice.ts';
import { claimKitchenAlert } from './queuedOrderMessage.ts';
import { recipientsAfterPrefs } from './prefs.ts';
import { sendCurrentRetryAttempts, type RetryAttempt } from './retry.ts';

Deno.test('booking alert claims one queued message with no order and trusts only the saved audience', async () => {
  let claimed = false;
  const db = {
    rpc(name: string, params: unknown) {
      assertEquals(name, 'claim_enqueued_order_push');
      assertEquals(params, { p_id: 'msg', p_event: 'kitchen_requested', p_order_id: null });
      const first = !claimed;
      claimed = true;
      return { data: first };
    },
    from(name: string) {
      assertEquals(name, 'push_messages');
      return this;
    },
    select(columns: string) {
      assertEquals(columns, 'recipient_user_ids, route, expires_at');
      return this;
    },
    eq(key: string, value: string) {
      assertEquals([key, value], ['id', 'msg']);
      return this;
    },
    single() {
      return { data: {
        recipient_user_ids: ['cook'], route: '/kitchens/provider', expires_at: '2030-01-01T00:00:00Z',
      } };
    },
  } as unknown as SupabaseClient;
  assertEquals(await claimKitchenAlert(db, 'msg', 'kitchen_requested'), {
    recipientUserIds: ['cook'], route: '/kitchens/provider', expiration: 1893456000,
  });
  assertEquals(await claimKitchenAlert(db, 'msg', 'kitchen_requested'), null);
});

Deno.test('all booking transitions have localized copy and stay outside the delivery-order path', () => {
  const muted = [{ user_id: 'u', transactional: false }];
  for (const event of [
    'kitchen_requested', 'kitchen_customer_cancelled', 'kitchen_quote_accepted',
    'kitchen_meal_confirmed', 'kitchen_declined', 'kitchen_quoted', 'kitchen_provider_cancelled',
  ]) {
    assert(!DELIVERY_NOTICE_EVENTS.has(event));
    assertEquals(recipientsAfterPrefs(event, ['u'], muted), event === 'kitchen_meal_confirmed' ? [] : ['u']);
    for (const locale of SUPPORTED_LOCALES) {
      assert(COPY[locale][event]);
      assertEquals(resolveCopy(event, locale), COPY[locale][event]);
    }
  }
});

Deno.test('booking retry keeps the message ID, deadline and target, never resends to a stale device', async () => {
  const attempt: RetryAttempt = {
    event: 'kitchen_quoted', attemptId: 'current', messageId: 'msg', attemptNo: 2,
    orderId: null, route: '/kitchens/bookings', token: 'ExpoPushToken[buyer]', recipientUserId: 'buyer',
    vertical: null, customTitle: null, customBody: null,
  };
  const deadline = new Date(Date.now() + 60000);
  const sent: Record<string, unknown>[] = [];
  const outcomes = new Map<string, string>();
  await sendCurrentRetryAttempts([attempt, { ...attempt, attemptId: 'stale' }], [{
    attempt_id: 'current', message_id: 'msg', token: attempt.token, user_id: 'buyer',
    expo_project_id: null, expires_at: deadline.toISOString(),
  }], {
    localeByUser: new Map([['buyer', 'it']]),
    fetchImpl: (_, init) => {
      sent.push(...JSON.parse(String(init?.body)));
      return Promise.resolve(Response.json({data: [{status:'ok', id:'ticket'}]}));
    },
    settleAttempt: outcome => {
      outcomes.set(outcome.attemptId, outcome.status);
      return Promise.resolve();
    },
  });
  assertEquals(sent.length, 1);
  assertEquals(sent[0].body, COPY.it.kitchen_quoted.body);
  assertEquals(sent[0].expiration, Math.floor(deadline.getTime() / 1000));
  assertEquals(sent[0].data, { event: 'kitchen_quoted', messageId: 'msg', orderId: '', route: '/kitchens/bookings' });
  assertEquals(outcomes.get('stale'), 'permanent_failed');
  assertEquals(outcomes.get('current'), 'expo_accepted');
});
