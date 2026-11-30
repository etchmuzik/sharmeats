import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// Only the disposable database's test clock settings and cron invocation use SQL.
// All order transitions, customer reads and dispatcher actions use signed sessions.
export async function checkKitchenProgress({ rpc, one, rows, fixture, dbUrl, cookId }) {
  const database = new URL(dbUrl);
  assert.equal(database.hostname, '127.0.0.1');
  assert.equal(database.port, '54322');
  const venue = fixture(1);
  const sql = query => execFileSync('psql', [dbUrl,'-XAtq','-v','ON_ERROR_STOP=1','-c',query],{ encoding:'utf8' }).trim();
  const original = JSON.parse(sql("select json_build_array(prep_time_low,prep_time_high) from public.restaurants where id='"+venue+"'"));
  assert.ok(original.length===2 && original.every(Number.isInteger));
  let receipt;
  // The new order snapshots its kitchen duration at checkout. Use a zero-minute
  // synthetic dish so both one-second reminder thresholds elapse in real time.
  sql("update public.restaurants set prep_time_low=0,prep_time_high=0 where id='"+venue+"'");
  try {
    [receipt] = await rpc('kitchen_customer','place_order',{
    p_restaurant_id:venue,p_address_id:fixture(431),p_cart:[{item_id:fixture(21),quantity:1}],
    p_customer_phone:'+201000000000',p_payment_method:'cash_on_delivery',p_idempotency_key:randomUUID(),
    });
  } finally {
    sql("update public.restaurants set prep_time_low="+original[0]+",prep_time_high="+original[1]+" where id='"+venue+"'");
  }
  const orderId = receipt.id;
  assert.match(orderId,/^[a-f0-9-]{36}$/);
  assert.match(cookId,/^[a-f0-9-]{36}$/);
  const advance = (actor, step) => rpc(actor,'advance_order_status',{p_order_id:orderId,p_new_status:step,p_note:null});
  const ticket = () => one('kitchen_customer','orders',{id:'eq.'+orderId,select:'id,status,ready_at,total_egp,payment_status'});
  const customerStage = actor => rpc(actor,'get_my_order_recovery',{p_order_id:orderId});
  // Apply the same ACL as the apps. Status history is independently audited
  // from the local database; the cook and buyer read their signed tickets.
  const states = () => JSON.parse(sql("select coalesce(json_agg(json_build_object('status',status,'actor_id',actor_id) order by created_at,id),'[]') from public.order_status_events where order_id='"+orderId+"'"));
  const queue = async () => (await rpc('ops','order_ops_exception_queue',{})).filter(item => item.order_id===orderId);
  const pushes = () => sql("select count(*) from public.push_messages where order_id='"+orderId+"' and event in ('order_ready','order_ready_pickup')");
  const tick = () => sql(`begin;
    select pg_advisory_xact_lock(hashtextextended('sharmeats:order-ops-exceptions',0));
    create temporary table original_settings on commit drop as
      select key,value from public.platform_settings where key in ('auto_advance_enabled','auto_advance_after_seconds');
    update public.platform_settings set value='true' where key='auto_advance_enabled';
    update public.platform_settings set value='1' where key='auto_advance_after_seconds';
    select public.auto_advance_sweep();
    select public.auto_advance_sweep();
    update public.platform_settings p set value=s.value from original_settings s where p.key=s.key;
    commit;`);
  const alerts = cause => Number(sql(`select count(*) from public.push_messages where order_id='${orderId}' and event='merchant_ticket_update'
    and recipient_user_ids @> array['${cookId}'::uuid] and route='/order/${orderId}' and idempotency_key like '%:${cause}'`));
  try {
    await advance('cook','accepted');
    for (const [step,cause,next] of [['accepted','kitchen_start_overdue','preparing'],['preparing','kitchen_ready_overdue','ready']]) {
      const before = await ticket();
      assert.equal(before.status,step);
      assert.equal(before.ready_at,null);
      assert.equal((await one('cook','orders',{id:'eq.'+orderId,select:'status'})).status,step);
      const history = states();
      await delay(1200);
      tick();
      assert.deepEqual(await ticket(),before);
      assert.deepEqual(states(),history);
      assert.equal(pushes(),'0');
      assert.equal(alerts(cause),1);
      const [incident] = await queue();
      assert.ok(incident.reasons.includes(cause));
      assert.ok(incident.ownership==='mine' || incident.ownership==='colleague');
      assert.ok(Date.parse(incident.response_due_at)>Date.parse(incident.opened_at));
      const [recovery] = await customerStage('kitchen_customer');
      assert.equal(recovery.stage,'kitchen_progress');
      assert.deepEqual(await customerStage('customer_ar'),[]);
      const blockedResolution = incident.ownership==='mine' ? /RECOVERY_NOT_CONFIRMED/ : /NOT_OWNER/;
      await assert.rejects(rpc('ops','manage_order_ops_exception',{p_order_id:orderId,p_episode:incident.episode,p_action:'resolve'}),blockedResolution);
      await advance('cook',next);
      assert.equal((await customerStage('kitchen_customer')).some(row => row.stage==='kitchen_progress'),false);
    }
    const ready = await ticket();
    assert.equal(ready.status,'ready');
    assert.ok(ready.ready_at);
    assert.equal(ready.total_egp,receipt.total_egp);
    const events = states();
    for (const step of ['preparing','ready']) assert.equal(events.filter(event => event.status===step && event.actor_id===cookId).length,1);
    tick();
    assert.equal((await queue()).some(item => item.reasons.some(reason => reason.startsWith('kitchen_'))),false);
    console.log('PASS signed customer and cook kitchen timeouts, one ticket alert per stage and genuine readiness');
    return {orderId,confirmedStages:['preparing','ready'],kitchenAlerts:2,fabricatedTransitions:0,customerRecovery:'kitchen_progress',privateToOwner:true};
  } finally {
    await advance('ops','cancelled');
  }
}
