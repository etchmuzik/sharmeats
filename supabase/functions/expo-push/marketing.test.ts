import { assertEquals, assertRejects } from 'jsr:@std/assert';
import { collectAudience, MARKETING_EVENTS } from './marketing.ts';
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
