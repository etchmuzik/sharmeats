import { assertEquals } from 'jsr:@std/assert';
import {
  parseRetryAttempts,
  sendRetryAttempts,
  type RetryAttempt,
  type RetryAttemptOutcome,
} from './retry.ts';

const FAILED_TOKEN = 'ExponentPushToken[failed-device]';
const HEALTHY_TOKEN = 'ExponentPushToken[healthy-device]';

function retryAttempt(overrides: Partial<RetryAttempt> = {}): RetryAttempt {
  return {
    attemptId: '20000000-0000-0000-0000-000000000002',
    messageId: '10000000-0000-0000-0000-000000000001',
    event: 'order_ready',
    orderId: '30000000-0000-0000-0000-000000000003',
    route: null,
    vertical: 'food',
    customTitle: 'Ready',
    customBody: 'Your order is ready',
    recipientUserId: '40000000-0000-0000-0000-000000000004',
    token: FAILED_TOKEN,
    attemptNo: 2,
    ...overrides,
  };
}

Deno.test('retry parser accepts a reclaimed initial attempt without widening the cap', () => {
  const parsed = parseRetryAttempts([{
    attempt_id: '20000000-0000-0000-0000-000000000001',
    message_id: '10000000-0000-0000-0000-000000000001',
    event: 'order_ready',
    order_id: null,
    route: null,
    vertical: 'food',
    custom_title: null,
    custom_body: null,
    recipient_user_id: null,
    token: FAILED_TOKEN,
    attempt_no: 1,
  }]);

  assertEquals(parsed?.[0]?.attemptNo, 1);
  assertEquals(parseRetryAttempts([{
    attempt_id: '20000000-0000-0000-0000-000000000001',
    message_id: '10000000-0000-0000-0000-000000000001',
    event: 'order_ready',
    token: FAILED_TOKEN,
    attempt_no: 6,
  }]), null);
});

Deno.test('retry send targets the claimed failed token and never fans out to another token', async () => {
  const requestBodies: unknown[] = [];
  const outcomes: RetryAttemptOutcome[] = [];

  await sendRetryAttempts([retryAttempt()], {
    fetchImpl: (_input, init) => {
      requestBodies.push(JSON.parse(String(init?.body)));
      return Promise.resolve(new Response(JSON.stringify({
        data: [{ status: 'ok', id: 'expo-ticket-2' }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    },
    settleAttempt: (outcome) => {
      outcomes.push(outcome);
      return Promise.resolve();
    },
  });

  assertEquals(requestBodies, [[{
    to: FAILED_TOKEN,
    sound: 'default',
    title: 'Ready',
    body: 'Your order is ready',
    data: {
      orderId: '30000000-0000-0000-0000-000000000003',
      event: 'order_ready',
      messageId: '10000000-0000-0000-0000-000000000001',
    },
  }]]);
  assertEquals(JSON.stringify(requestBodies).includes(HEALTHY_TOKEN), false);
  assertEquals(outcomes, [{
    attemptId: '20000000-0000-0000-0000-000000000002',
    status: 'expo_accepted',
    ticketId: 'expo-ticket-2',
    errorCode: null,
    errorDetail: null,
  }]);
});

Deno.test('retry attempt is not marked expo_accepted before Expo returns its real outcome', async () => {
  let resolveFetch: ((response: Response) => void) | undefined;
  const outcomes: RetryAttemptOutcome[] = [];
  const deferredResponse = new Promise<Response>((resolve) => {
    resolveFetch = resolve;
  });

  const send = sendRetryAttempts([retryAttempt()], {
    fetchImpl: () => deferredResponse,
    settleAttempt: (outcome) => {
      outcomes.push(outcome);
      return Promise.resolve();
    },
  });

  // Let sendRetryAttempts reach and await fetch. The old dispatcher marked the
  // attempt accepted immediately after merely queueing net.http_post.
  await Promise.resolve();
  assertEquals(outcomes, []);

  resolveFetch!(new Response(JSON.stringify({
    data: [{
      status: 'error',
      message: 'rate limited',
      details: { error: 'MessageRateExceeded' },
    }],
  }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }));
  await send;

  assertEquals(outcomes, [{
    attemptId: '20000000-0000-0000-0000-000000000002',
    status: 'retryable_failed',
    ticketId: null,
    errorCode: 'MessageRateExceeded',
    errorDetail: 'rate limited',
  }]);
});

Deno.test('one failed settle write does not discard the other outcomes Expo already reported', async () => {
  // Three claimed attempts in one Expo chunk; the DB write for the FIRST
  // outcome fails. The two remaining outcomes must still be settled, the dead
  // token still pruned, and the failure counted — otherwise the unsettled
  // attempts sit in 'processing', are reclaimed after 10 minutes and re-sent to
  // devices Expo already accepted.
  const attempts = [
    retryAttempt({ attemptId: '20000000-0000-0000-0000-000000000011', token: 'ExponentPushToken[a]' }),
    retryAttempt({ attemptId: '20000000-0000-0000-0000-000000000012', token: 'ExponentPushToken[b]' }),
    retryAttempt({ attemptId: '20000000-0000-0000-0000-000000000013', token: 'ExponentPushToken[c]' }),
  ];
  const settled: string[] = [];
  const failedWrites: string[] = [];

  const summary = await sendRetryAttempts(attempts, {
    fetchImpl: () =>
      Promise.resolve(new Response(JSON.stringify({
        data: [
          { status: 'ok', id: 'ticket-a' },
          { status: 'ok', id: 'ticket-b' },
          { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    settleAttempt: (outcome) => {
      if (outcome.attemptId === '20000000-0000-0000-0000-000000000011') {
        failedWrites.push(outcome.attemptId);
        return Promise.reject(new Error('PGRST: connection reset'));
      }
      settled.push(outcome.attemptId);
      return Promise.resolve();
    },
  });

  assertEquals(failedWrites, ['20000000-0000-0000-0000-000000000011']);
  assertEquals(settled, [
    '20000000-0000-0000-0000-000000000012',
    '20000000-0000-0000-0000-000000000013',
  ]);
  assertEquals(summary.settleFailures, 1);
  assertEquals(summary.accepted, 2);
  assertEquals(summary.failed, 1);
  assertEquals(summary.deadTokens, ['ExponentPushToken[c]']);
});

Deno.test('offer fallback skips an elapsed or unknown deadline and expires live offers at Expo', async () => {
  const deadline = new Date(Date.now() + 60_000).toISOString();
  const rows = [
    retryAttempt({ attemptId: 'elapsed', event: 'new_offer', offerExpiresAt: new Date(0).toISOString() }),
    retryAttempt({ attemptId: 'unknown', event: 'new_offer' }),
    retryAttempt({ attemptId: 'current', event: 'new_offer', offerExpiresAt: deadline }),
  ];
  const outcomes: RetryAttemptOutcome[] = [];
  const messages: { expiration: number; channelId: string }[] = [];
  await sendRetryAttempts(rows, {
    fetchImpl: (_url, init) => {
      messages.push(...JSON.parse(String(init?.body)));
      return Promise.resolve(Response.json({ data: [{ status: 'ok', id: 'ticket-1' }] }));
    },
    settleAttempt: async (outcome) => { outcomes.push(outcome); },
  });
  assertEquals(messages.length, 1);
  assertEquals(messages[0].channelId, 'offers');
  assertEquals(messages[0].expiration, Math.floor(Date.parse(deadline) / 1000));
  assertEquals(outcomes.map(({attemptId, status}) => [attemptId, status]), [
    ['elapsed','permanent_failed'], ['unknown','permanent_failed'], ['current','expo_accepted'],
  ]);
});

function driverOffer(overrides: Partial<RetryAttempt> = {}): RetryAttempt {
  return retryAttempt({
    event: 'new_offer', attemptNo: 1, assignmentId: 'assignment-1',
    offerExpiresAt: new Date(Date.now() + 45_000).toISOString(),
    customTitle: null, customBody: null, ...overrides,
  });
}

Deno.test('offer rate rejection waits once, reserves a fresh attempt, and skips accepted siblings', async () => {
  const failed = driverOffer();
  const healthy = driverOffer({ attemptId: 'other-phone', token: HEALTHY_TOKEN });
  const retry = { ...failed, attemptNo: 2, attemptId: 'retry' };
  const calls: string[][] = [];
  const settled: RetryAttemptOutcome[] = [];
  const delays: number[] = [];
  const claims: string[][] = [];
  const summary = await sendRetryAttempts([failed, healthy], {
    fetchImpl: (_url, init) => {
      const messages = JSON.parse(String(init?.body));
      calls.push(messages.map((message: { to: string }) => message.to));
      if (calls.length === 1) {
        return Promise.resolve(Response.json({ data: [
          { status: 'error', details: { error: 'MessageRateExceeded' } },
          { status: 'ok', id: 'ticket-other' },
        ] }));
      }
      return Promise.resolve(Response.json({ data: [{ status: 'ok', id: 'ticket-retry' }] }));
    },
    settleAttempt: async outcome => { settled.push(outcome); },
    sleep: async ms => { delays.push(ms); },
    claimOfferRetries: async ids => {
      claims.push(ids);
      return [retry, retry, { ...retry, token: HEALTHY_TOKEN }, { ...retry, assignmentId: 'different' }];
    },
  });
  assertEquals(calls, [[FAILED_TOKEN, HEALTHY_TOKEN], [FAILED_TOKEN]]);
  assertEquals(delays, [2000]);
  assertEquals(claims, [[failed.attemptId]]);
  assertEquals(settled.map(o => [o.attemptId, o.status, o.ticketId]), [
    [failed.attemptId, 'retryable_failed', null], ['other-phone', 'expo_accepted', 'ticket-other'],
    ['retry', 'expo_accepted', 'ticket-retry'],
  ]);
  assertEquals(summary, { total: 3, failed: 1, accepted: 2, deadTokens: [], settleFailures: 0 });
});

Deno.test('HTTP 429 with a short Retry-After gets one retry, then stops even on another 429', async () => {
  const offer = driverOffer();
  const outcomes: RetryAttemptOutcome[] = [];
  const waits: number[] = [];
  const calls: { priority: string; expiration: number; data: { assignmentId: string } }[] = [];
  await sendRetryAttempts([offer], {
    fetchImpl: (_url, init) => {
      calls.push(...JSON.parse(String(init?.body)));
      return Promise.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '2' } }));
    },
    settleAttempt: async outcome => { outcomes.push(outcome); },
    sleep: async ms => { waits.push(ms); },
    claimOfferRetries: async () => [{ ...offer, attemptNo: 2, attemptId: 'second' }],
  });
  assertEquals(waits, [2000]);
  assertEquals(calls.length, 2);
  assertEquals(calls[0].priority, 'high');
  assertEquals(calls[1].expiration, Math.floor(Date.parse(offer.offerExpiresAt!) / 1000));
  assertEquals(calls[1].data.assignmentId, offer.assignmentId);
  assertEquals(outcomes.map(o => [o.status, o.errorCode]),
    [['retryable_failed', 'HTTP_429'], ['permanent_failed', 'HTTP_429']]);
});

Deno.test('ambiguous, permanent, slow, and exhausted offer outcomes never create a retry', async () => {
  const rate = { status: 'error', details: { error: 'MessageRateExceeded' } };
  const cases: [string, () => Promise<Response>, Partial<RetryAttempt>?][] = [
    ['network', () => Promise.reject(new Error('timeout'))],
    ['server error', async () => new Response(null, { status: 503 })],
    ['empty ticket', async () => Response.json({ data: [] })],
    ['accepted without ID', async () => Response.json({ data: [{ status: 'ok' }] })],
    ['invalid JSON', async () => new Response('{')],
    ['mismatched count', async () => Response.json({ data: [rate, rate] })],
    ['rejection with ID', async () => Response.json({ data: [{ ...rate, id: 'ambiguous' }] })],
    ['unknown ticket', async () => Response.json({ data: [{ ...rate, status: 'maybe' }] })],
    ['dead token', async () => Response.json({ data: [{ status: 'error', details: { error: 'DeviceNotRegistered' } }] })],
    ['long wait', async () => new Response(null, { status: 429, headers: { 'Retry-After': '30' } })],
    ['future date', async () => new Response(null, { status: 429,
      headers: { 'Retry-After': new Date(Date.now() + 30_000).toUTCString() } })],
    ['fractional wait', async () => new Response(null, { status: 429, headers: { 'Retry-After': '2.5' } })],
    ['invalid wait', async () => new Response(null, { status: 429, headers: { 'Retry-After': 'later' } })],
    ['insufficient time', async () => Response.json({ data: [rate] }), { offerExpiresAt: new Date(Date.now() + 6_000).toISOString() }],
    ['no assignment', async () => Response.json({ data: [rate] }), { assignmentId: undefined }],
  ];
  for (const [label, fetchImpl, overrides] of cases) {
    const settled: RetryAttemptOutcome[] = [];
    const result = await sendRetryAttempts([driverOffer(overrides)], {
      fetchImpl,
      settleAttempt: async outcome => { settled.push(outcome); },
      sleep: async () => { throw new Error('unexpected sleep: ' + label); },
      claimOfferRetries: async () => { throw new Error('unexpected retry: ' + label); },
    });
    assertEquals(settled.map(row => row.status), ['permanent_failed'], label);
    assertEquals(result.deadTokens, label === 'dead token' ? [FAILED_TOKEN] : [], label);
  }
});

Deno.test('no offer re-send after a failed settlement, lost claim or consumed response window', async () => {
  for (const scenario of ['settlement failed', 'claim failed', 'no longer current', 'not enough time', 'third attempt']) {
    const first = driverOffer();
    let sends = 0;
    let claims = 0;
    const summary = await sendRetryAttempts([first], {
      fetchImpl: async () => { sends++; return new Response(null, { status: 429 }); },
      settleAttempt: async () => { if (scenario === 'settlement failed') throw new Error('database unavailable'); },
      sleep: async () => {},
      claimOfferRetries: async () => {
        claims++;
        if (scenario === 'claim failed') throw new Error('unknown claim result');
        if (scenario === 'no longer current') return [];
        return [{ ...first, attemptId: 'next', attemptNo: scenario === 'third attempt' ? 3 : 2,
          offerExpiresAt: new Date(Date.now() + 4_900).toISOString() }];
      },
    });
    assertEquals(sends, 1, scenario);
    assertEquals(claims, scenario === 'settlement failed' ? 0 : 1, scenario);
    assertEquals(summary.settleFailures, scenario === 'settlement failed' ? 1 : 0, scenario);
  }
});
