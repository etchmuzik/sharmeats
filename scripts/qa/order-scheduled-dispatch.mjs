import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// The local fixture temporarily enables scheduling and manual dispatch in its
// own zone. The customer, cook, dispatcher and driver use normal signed RPCs.
export async function checkScheduledDispatch({ rpc, one, rows, fixture, dbUrl }) {
  const database = new URL(dbUrl);
  assert.equal(database.hostname,'127.0.0.1');
  assert.equal(database.port,'54322');
  const sql = query => execFileSync('psql',[dbUrl,'-XAtq','-v','ON_ERROR_STOP=1','-c',query],{encoding:'utf8'}).trim();
  const previousSchedule = sql("select value from public.platform_settings where key='scheduled_orders_enabled'");
  const previousMode = sql("select coalesce(dispatch_mode::text,'') from public.zones where id='naama'");
  assert.ok(['true','false'].includes(previousSchedule));
  assert.ok(['auto','manual',''].includes(previousMode));
  const ids=[];
  const assign = id => rpc('ops','dispatch_offer_driver',{p_order_id:id,p_driver_id:fixture(8),p_previous_offer_id:null});
  const advance = (who,id,step) => rpc(who,'advance_order_status',{p_order_id:id,p_new_status:step,p_note:null});
  const offers = id => rows('ops','order_assignments',{order_id:'eq.'+id,select:'id,driver_id,status'});
  const ticket = id => one('schedule_customer','orders',{id:'eq.'+id,select:'id,status,placed_at,eta_at,scheduled_for,sla_minutes,assigned_driver_id,rider,kitchen_prep_minutes,kitchen_start_at,kitchen_ready_by'});
  const evidence=[];
  const busy = extra => rpc('cook','set_busy_mode',{p_restaurant_id:fixture(1),p_extra_minutes:extra,p_duration_minutes:30});
  const kitchen = await one('cook','restaurants',{id:'eq.'+fixture(1),select:'prep_time_high,busy_until,busy_extra_minutes'});
  assert.equal(kitchen.busy_extra_minutes,0);
  sql("begin; update public.platform_settings set value='true' where key='scheduled_orders_enabled'; update public.zones set dispatch_mode='manual' where id='naama'; commit;");
  try {
    await busy(10);
    const slots = (actor,times) => rpc(actor,'get_checkout_delivery_slots',{p_restaurant_id:fixture(1),p_address_id:fixture(432),p_times:times});
    const soon = new Date(Date.now()+60_000).toISOString();
    await assert.rejects(slots('customer_ar',[soon]),/ADDRESS_NOT_FOUND/);
    const [tooSoon] = await slots('schedule_customer',[soon]);
    assert.equal(tooSoon.reason,'too_soon');
    const currentLead = Date.parse(soon)-Date.parse(tooSoon.prep_start_at);
    // Book while the 5-second margin is still positive; cross the actual
    // server-computed lead boundary before the dispatcher's real offer action.
    for (const scenario of ['future','boundary']) {
      const future = scenario==='future';
      const promise = new Date(Date.now()+(future?240*60_000:currentLead+5000)).toISOString();
      const [slot] = await slots('schedule_customer',[promise]);
      assert.equal(slot.available,true);
      const [receipt]=await rpc('schedule_customer','place_order',{
        p_restaurant_id:fixture(1),p_address_id:fixture(432),p_cart:[{item_id:fixture(21),quantity:1}],
        p_customer_phone:'+201000000000',p_payment_method:'cash_on_delivery',p_idempotency_key:randomUUID(),p_scheduled_for:promise,
      });
      const id=receipt.id;
      assert.match(id,/^[a-f0-9-]{36}$/);
      ids.push(id);
      await advance('cook',id,'accepted');
      const initial=await ticket(id);
      const offerAt=await rpc('ops','dispatch_offer_at',{p_scheduled_for:initial.scheduled_for,p_sla_minutes:initial.sla_minutes});
      assert.equal(Date.parse(offerAt),Date.parse(promise)-Math.max(0,initial.sla_minutes)*60_000);
      assert.equal(Date.parse(initial.eta_at),Date.parse(promise));
      assert.equal(initial.kitchen_prep_minutes,Math.min(initial.sla_minutes,kitchen.prep_time_high+(future?0:10)));
      const startAt=Math.max(Date.parse(initial.placed_at),Date.parse(offerAt));
      assert.equal(Date.parse(initial.kitchen_start_at),startAt);
      assert.equal(Date.parse(initial.kitchen_ready_by),Math.min(Date.parse(promise),startAt+initial.kitchen_prep_minutes*60_000));
      assert.equal(Date.parse(slot.prep_start_at),startAt);
      assert.ok(Date.parse(slot.pickup_at)>=Date.parse(initial.kitchen_ready_by));
      if(future) {
        assert.ok(Date.parse(offerAt)>Date.now());
        assert.equal(sql("select public.auto_assign_order('"+id+"') is null"),'t');
        await assert.rejects(assign(id),/SCHEDULED_DISPATCH_NOT_DUE/);
        assert.deepEqual(await offers(id),[]);
        assert.deepEqual(await ticket(id),initial);
      } else {
        await busy(0);
        assert.deepEqual(await ticket(id),initial);
        await delay(Math.max(0,Date.parse(offerAt)-Date.now())+100);
        assert.ok(Date.parse(offerAt)<=Date.now());
        await assign(id);await assign(id);
        const reservations=await offers(id);
        assert.equal(reservations.length,1);
        assert.equal(reservations[0].status,'offered');
        assert.equal((await ticket(id)).rider,null);
        for(let attempt=0;attempt<2;attempt++) await rpc('driver_a','driver_respond',{p_assignment_id:reservations[0].id,p_accept:true});
        assert.equal((await offers(id))[0].status,'accepted');
        assert.ok((await ticket(id)).rider);
      }
      evidence.push({orderId:id,promisedAt:promise,offerAt,kitchenStartAt:initial.kitchen_start_at,kitchenReadyBy:initial.kitchen_ready_by,capturedPrepMinutes:initial.kitchen_prep_minutes,driverOffers:(await offers(id)).length});
    }
  } finally {
    sql("begin; update public.platform_settings set value='"+previousSchedule+"' where key='scheduled_orders_enabled'; update public.zones set dispatch_mode="+(previousMode?"'"+previousMode+"'":"null")+" where id='naama'; commit;");
    const cleanup=await Promise.allSettled([busy(0),...ids.map(id=>advance('ops',id,'cancelled'))]);
    for (const result of cleanup) if(result.status==='rejected') throw result.reason;
  }
  console.log('PASS signed early and due scheduled dispatch, helper parity, one offer and accepted rider');
  return evidence;
}
