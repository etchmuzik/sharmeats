import { assertEquals } from 'jsr:@std/assert@1';
import { createHmac } from 'node:crypto';
import { handlePaymobWebhook } from './handler.ts';
import { buildHmacString } from './verify.ts';

function failedTransaction(): Record<string, unknown> {
  return {
    amount_cents: 15000,
    created_at: '2026-09-02T10:00:00Z',
    currency: 'EGP',
    error_occured: true,
    has_parent_transaction: false,
    id: 987654,
    integration_id: 111,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 555 },
    owner: 42,
    pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    success: false,
  };
}

Deno.test('a failed-payment persistence error returns 500 and does not emit a false failure push', async () => {
  const hmacSecret = 'test_hmac_secret';
  const obj = failedTransaction();
  const hmac = createHmac('sha512', hmacSecret)
    .update(buildHmacString(obj))
    .digest('hex');
  let pushCalls = 0;
  const logs: string[] = [];

  const admin = {
    from: (table: string) => {
      if (table !== 'payment_attempts') throw new Error(`unexpected table: ${table}`);
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () => Promise.resolve({
              data: {
                id: 'attempt-1',
                order_id: 'order-1',
                user_id: 'user-1',
                amount_egp: 150,
                integration_id: '111',
                status: 'ready',
                provider_txn_id: null,
              },
              error: null,
            }),
          }),
        }),
        update: () => {
          const q = {eq: () => q, is: () => q, select: () => q,
            maybeSingle: () => Promise.resolve({data:null,error:{message:'write unavailable'}})};
          return q;
        },
      };
    },
  };

  const response = await handlePaymobWebhook(
    new Request(`https://example.test/paymob-webhook?hmac=${hmac}`, {
      method: 'POST',
      body: JSON.stringify({ obj }),
    }),
    {
      getEnv: (name) => ({
        PAYMOB_HMAC_SECRET: hmacSecret,
        PAYMOB_INTEGRATION_ID: '111',
        SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
      })[name],
      createAdmin: () => admin as never,
      sendPush: () => {
        pushCalls++;
      },
      logError: (message) => logs.push(message),
    },
  );

  assertEquals(response.status, 500);
  assertEquals(await response.text(), 'database unavailable');
  assertEquals(pushCalls, 0);
  assertEquals(logs, [
    'paymob webhook: failed to persist unsuccessful transaction for attempt attempt-1: write unavailable',
  ]);
});

Deno.test('acknowledges late capture only with the same paid attempt, order and full refund', async () => {
  const secret='synthetic-capture-replay';
  const obj={...failedTransaction(), success:true};
  const hmac=createHmac('sha512',secret).update(buildHmacString(obj)).digest('hex');
  for (const [matching,expected] of [[true,200],[false,409]] as const) {
    let notices=0;
    const admin={
      rpc:()=>({data:null,error:{message:'ORDER_NOT_PAYABLE'}}),
      from:(table:string)=>{
        const row=table==='payment_attempts'?{id:'attempt',order_id:'ticket',user_id:'customer',amount_egp:150,integration_id:'111',status:'paid',provider_txn_id:'987654'}
          :table==='orders'||matching?{id:'receipt'}:null;
        const q={select:()=>q,eq:()=>q,not:()=>q,maybeSingle:()=>({data:row,error:null})};
        return q;
      },
    };
    const req=new Request('http://localhost/capture?hmac='+hmac,{method:'POST',body:JSON.stringify({obj})});
    const env:Record<string,string>={PAYMOB_HMAC_SECRET:secret,PAYMOB_INTEGRATION_ID:'111',SUPABASE_URL:'http://localhost',SUPABASE_SERVICE_ROLE_KEY:'fixture'};
    const r=await handlePaymobWebhook(req,{getEnv:k=>env[k],createAdmin:()=>admin as never,sendPush:()=>{notices++;}});
    assertEquals(r.status,expected);assertEquals(notices,0);
  }
});
