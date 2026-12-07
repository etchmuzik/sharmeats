import { assertEquals } from 'jsr:@std/assert@1';
import { verifySignature } from '../_shared/menyo/signature.ts';
import { classifyDelivery, drainOutbox, type OutboxRow } from './handler.ts';

const SECRET = 'w'.repeat(48);

Deno.test('classifies Menyo responses per the contract', () => {
  assertEquals(classifyDelivery(200), 'delivered');
  assertEquals(classifyDelivery(204), 'delivered');
  for (const s of [401, 408, 425, 429, 500, 502, 503]) assertEquals(classifyDelivery(s), 'retry');
  assertEquals(classifyDelivery(null), 'retry');
  for (const s of [400, 403, 404, 409, 413, 422]) assertEquals(classifyDelivery(s), 'dead');
});

Deno.test('signs every event so Menyo can verify the exact bytes', async () => {
  const sent: { headers: Headers; body: string }[] = [];
  const rows: OutboxRow[] = [{ id: 'evt-1', payload: { id: 'evt-1', type: 'order.placed' }, attempts: 1 }];
  const completed: [string, string][] = [];
  let claimed = false;
  const counts = await drainOutbox({
    baseUrl: 'https://menyo.test',
    webhookSecret: SECRET,
    claim: () => Promise.resolve(claimed ? [] : ((claimed = true), rows)),
    complete: (id, outcome) => Promise.resolve(void completed.push([id, outcome])),
    fetchImpl: (_url, init) => {
      sent.push({ headers: new Headers(init.headers), body: String(init.body) });
      return Promise.resolve(new Response('{"status":"applied"}', { status: 200 }));
    },
  });
  assertEquals(counts, { delivered: 1, retry: 0, dead: 0 });
  assertEquals(completed, [['evt-1', 'delivered']]);
  const h = sent[0].headers;
  assertEquals(h.get('x-sharmeats-event-id'), 'evt-1');
  const verdict = await verifySignature({ secrets: [SECRET], timestamp: h.get('x-sharmeats-timestamp'), signature: h.get('x-sharmeats-signature'), rawBody: sent[0].body });
  assertEquals(verdict, { ok: true });
});

Deno.test('network failures retry and 422s dead-letter', async () => {
  const outcomes: Record<string, string> = {};
  let calls = 0;
  await drainOutbox({
    baseUrl: 'https://menyo.test',
    webhookSecret: SECRET,
    claim: () => Promise.resolve(calls++ === 0 ? [{ id: 'a', payload: { id: 'a' }, attempts: 1 }, { id: 'b', payload: { id: 'b' }, attempts: 1 }] : []),
    complete: (id, outcome) => Promise.resolve(void (outcomes[id] = outcome)),
    fetchImpl: (_url, init) =>
      JSON.parse(String(init.body)).id === 'a'
        ? Promise.reject(new TypeError('connection reset'))
        : Promise.resolve(new Response('{"error":{"code":"INVALID_EVENT"}}', { status: 422 })),
  });
  assertEquals(outcomes, { a: 'retry', b: 'dead' });
});
