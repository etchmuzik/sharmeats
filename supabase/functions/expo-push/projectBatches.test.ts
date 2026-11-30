import { assertEquals } from 'jsr:@std/assert@1';
import { expoProjectBatches, isExpoPushToken } from './projectBatches.ts';
import { sendCurrentRetryAttempts, type RetryAttempt, type RetryAttemptOutcome } from './retry.ts';

Deno.test('provider batches never mix projects and keep legacy tokens separate', () => {
  const a = 'driver-project', b = 'customer-project';
  const projects = [a, b, null, ...Array<string>(100).fill(a), null, b];
  const batches = expoProjectBatches(projects, project => project);
  assertEquals(batches.map(items => items.length), [100, 2, 1, 1, 1]);
  for (const batch of batches) assertEquals(new Set(batch).size, 1);
  assertEquals(isExpoPushToken('ExpoPushToken[one-new]'), true);
  assertEquals(isExpoPushToken('ExponentPushToken[one-old]'), true);
  assertEquals(isExpoPushToken('ExponentPushTokenBroken'), false);
});

Deno.test('retry fanout rejects deleted or transferred targets and sends separate project requests', async () => {
  const attempts: RetryAttempt[] = ['customer', 'kitchen', 'transferred', 'revoked'].map((name, i) => ({
    attemptId: 'a'+i, messageId: 'm', event: 'new_message', orderId: 'order', route: null, vertical: null,
    customTitle: null, customBody: null, recipientUserId: 'owner', token: 'ExpoPushToken['+name+']', attemptNo: 2,
  }));
  const targets = attempts.slice(0, 3).map((a, index) => ({ attempt_id: a.attemptId, message_id: a.messageId,
    token: a.token, user_id: index === 2 ? 'next-owner' : 'owner', expo_project_id: 'project'+index }));
  const posted: string[][] = [], settled: RetryAttemptOutcome[] = [];
  const summary = await sendCurrentRetryAttempts(attempts, targets, {
    fetchImpl: (_input, init) => {
      const batch = JSON.parse(String(init?.body)) as {to: string}[];
      posted.push(batch.map(m => m.to));
      return Promise.resolve(Response.json({data: batch.map(() => ({ status: 'ok', id: 'ticket' }))}));
    },
    settleAttempt: outcome => { settled.push(outcome); return Promise.resolve(); },
  });
  assertEquals(posted, [[attempts[0].token], [attempts[1].token]]);
  assertEquals(settled.filter(o => o.errorCode === 'AUDIENCE_CHANGED').map(o => o.attemptId), ['a2','a3']);
  assertEquals([summary.total, summary.accepted, summary.failed, summary.settleFailures], [4,2,2,0]);
});
