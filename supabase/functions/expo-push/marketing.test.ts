import { assertEquals, assertRejects } from 'jsr:@std/assert';
import { collectAudience, MARKETING_EVENTS, recordPromotionAttempts, settlePromotionChunk } from './marketing.ts';
import { sendCurrentRetryAttempts } from './retry.ts';

Deno.test('large promotions respect the API row cap without skipping an installation on deletion', async () => {
  const ids = Array.from({ length: 1142 }, (_, i) => ({ id: String(i).padStart(4,'0') }));
  const full = ids.slice();
  const audience = await collectAudience(async (after, size) => {
    if (after) ids.shift();
    return await Promise.resolve(ids.filter(row => !after || row.id > after).slice(0,size));
  });
  assertEquals(audience, full);
  await assertRejects(() => collectAudience(() => Promise.resolve([{id: 'a'}, {id:'a'}])));
  assertEquals([...MARKETING_EVENTS].sort(), ['campaign','cart_reminder','reorder_reminder']);
});

Deno.test('an eligible campaign retry carries the original restaurant, message, campaign and expiry', async () => {
  const expires = new Date(Date.now()+60000).toISOString();
  const bodies: { data: unknown; expiration: number }[] = [];
  await sendCurrentRetryAttempts([{
    attemptId:'a',messageId:'m',event:'campaign',orderId:null,route:'/restaurant/venue',vertical:null,
    customTitle:'Title',customBody:'Body',recipientUserId:'user',token:'ExpoPushToken[test]',attemptNo:2,
  }], [{
    attempt_id:'a',message_id:'m',token:'ExpoPushToken[test]',user_id:'user',expo_project_id:'customer',
    campaign_id:'campaign-id',expires_at:expires,
  }], {
    fetchImpl: (_url,options) => {
      bodies.push(...JSON.parse(String(options?.body)));
      return Promise.resolve(Response.json({ data:[{status:'ok',id:'ticket'}] }));
    },
    settleAttempt: () => Promise.resolve(),
  });
  assertEquals(bodies[0].data, { orderId:'',event:'campaign',messageId:'m',campaignId:'campaign-id',route:'/restaurant/venue' });
  assertEquals(bodies[0].expiration, Math.floor(Date.parse(expires)/1000));
});

type SettlementClient = Parameters<typeof settlePromotionChunk>[0];

Deno.test('one RPC settles each marketing chunk, including non-OK HTTP outcomes', async () => {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { error: null };
    },
  } as unknown as SettlementClient;
  await settlePromotionChunk(client, 'promotion', Array.from({length: 100}, (_, i) => ({
    attemptId: 'attempt-' + i, status: 'expo_accepted', ticketId: 'ticket-' + i,
  })));
  await settlePromotionChunk(client, 'promotion', [
    { attemptId: 'attempt-100', status: 'retryable_failed', errorCode: 'HTTP_429', errorDetail: 'x'.repeat(550) },
    { attemptId: 'attempt-101', status: 'permanent_failed', errorCode: 'DeviceNotRegistered' },
  ]);
  await settlePromotionChunk(client, 'promotion', []);
  assertEquals(calls.map(call => call.name), ['settle_promotion_attempts', 'settle_promotion_attempts']);
  const first = calls[0].args.p_outcomes as unknown[];
  assertEquals(first.length, 100);
  assertEquals(first[99], {
    attempt_id: 'attempt-99', status: 'expo_accepted', ticket_id: 'ticket-99', error_code: null, error_detail: null,
  });
  assertEquals(calls[1].args, {
    p_message_id: 'promotion',
    p_outcomes: [
      { attempt_id: 'attempt-100', status: 'retryable_failed', ticket_id: null, error_code: 'HTTP_429', error_detail: 'x'.repeat(500) },
      { attempt_id: 'attempt-101', status: 'permanent_failed', ticket_id: null, error_code: 'DeviceNotRegistered', error_detail: null },
    ],
  });
});

Deno.test('a missing promotion RPC or lost response falls back only to the exact attempt writes', async () => {
  for (const thrown of [false, true]) {
    const calls: [string, string][] = [];
    const warnings: string[] = [];
    const client = {
      rpc: async (name: string, args: Record<string, string>) => {
        calls.push([name, args.p_attempt_id ?? args.p_message_id]);
        if (name === 'settle_promotion_attempts') {
          if (thrown) throw new Error('connection reset');
          return { error: { message: 'function is not available' } };
        }
        return { error: null };
      },
    } as unknown as SettlementClient;
    await settlePromotionChunk(client, 'promotion', [
      { attemptId: 'first', status: 'expo_accepted', ticketId: 'ticket' },
      { attemptId: 'second', status: 'retryable_failed', errorCode: 'NETWORK' },
    ], warning => warnings.push(warning));
    assertEquals(calls, [
      ['settle_promotion_attempts', 'promotion'],
      ['settle_push_attempt', 'first'],
      ['settle_push_attempt', 'second'],
    ]);
    assertEquals(warnings.length, 1);
  }
});

Deno.test('a campaign records all attempts together and rejects failed writes before sending', async () => {
  const batches: { id: string; token_snapshot: string; message_id: string }[][] = [];
  const client = {
    from: (table: string) => {
      assertEquals(table, 'push_attempts');
      return { insert: (rows: typeof batches[number]) => {
        batches.push(rows);
        return Promise.resolve({ error: batches.length > 1 ? { message: 'duplicate' } : null });
      }};
    },
  } as unknown as SettlementClient;
  const seeds = Array.from({ length: 1142 }, (_, i) => ({
    userId: 'buyer-' + i, token: 'ExpoPushToken[' + i + ']', tokenId: 'device-' + i,
  }));
  const attempts = await recordPromotionAttempts(client, 'promo', seeds);
  assertEquals(batches.length, 1);
  assertEquals(new Set(batches[0].map(a => a.id)).size, seeds.length);
  assertEquals(batches[0].map(a => [a.id, a.token_snapshot, a.message_id]),
               attempts.map(a => [a.attemptId, a.token, 'promo']));
  await assertRejects(() => recordPromotionAttempts(client, 'promo', seeds), Error, 'Promotion attempts unavailable');
});
