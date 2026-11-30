import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// Runs only in the disposable local Supabase workflow. Normal cook/customer
// writes and readbacks use their signed PostgREST sessions. The only privileged
// operations suspend and restore the two local clock jobs and inspect DB time.
export async function checkTimedStock({ rpc, rows, one, fixture, dbUrl }) {
  const url = new URL(dbUrl);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '54322');
  const sql = query => execFileSync('psql', [dbUrl,'-XAtq','-v','ON_ERROR_STOP=1','-c',query], { encoding:'utf8' }).trim();
  const jobs = "jobname in ('sharmeats-restore-dish-stock','sharmeats-restore-modifier-stock')";
  assert.equal(sql('select count(*) from cron.job where active and ' + jobs), '2');
  const meal = fixture(2), extra = fixture(4), key = randomUUID();
  const item = (available, timer) => rpc('cook','merchant_set_menu_item_available',{ p_item_id:meal,p_available:available,...timer });
  const option = (available, timer) => rpc('cook','merchant_set_modifier_option_available',{ p_option_id:extra,p_available:available,...timer });
  const dishFilter = { id:'eq.' + meal, select:'id,is_available,item_in_stock,restock_at' };
  const extraFilter = { id:'eq.' + extra, select:'id,is_available,option_in_stock,restock_at' };
  const line = { item_id:meal, quantity:1, modifier_option_ids:[fixture(3),extra], modifier_quantities:{ [extra]:2 } };
  const place = () => rpc('customer_en','place_order',{
    p_restaurant_id:fixture(1),p_address_id:fixture(7),p_cart:[line],p_payment_method:'cash_on_delivery',
    p_customer_phone:'+201000000000',p_idempotency_key:key,
  });
  let orderId;
  sql('select cron.alter_job(jobid, active := false) from cron.job where ' + jobs);
  try {
    await item(false, { p_duration_minutes:15 });
    const kitchen = await one('cook','menu_items',dishFilter);
    assert.equal(kitchen.item_in_stock,false);
    assert.ok(Date.parse(kitchen.restock_at) - Date.now() > 14 * 60_000);
    assert.deepEqual(await rows('customer_en','menu_items',dishFilter),[]);
    await assert.rejects(place,/ITEM_UNAVAILABLE/);
    await item(true);
    await option(false,{ p_duration_minutes:15 });
    const addOn = await one('customer_en','modifier_options',extraFilter);
    assert.equal(addOn.option_in_stock,false);
    await assert.rejects(place,/MODIFIER_UNAVAILABLE/);
    await option(false); // A manual indefinite override clears the previous schedule.
    assert.equal((await one('cook','modifier_options',extraFilter)).restock_at,null);
    const deadline = sql("select to_char((clock_timestamp()+interval '4 seconds') at time zone 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')");
    await item(false,{ p_restock_at:deadline });
    await option(false,{ p_restock_at:deadline });
    const stop = Date.now()+15_000;
    let dishRows, extraRows;
    do {
      [dishRows,extraRows] = await Promise.all([
        rows('customer_en','menu_items',{...dishFilter,item_in_stock:'eq.true'}),
        rows('customer_en','modifier_options',extraFilter),
      ]);
      // The option shares its parent's customer visibility. Both may be hidden until the dish deadline.
      if (dishRows.length === 1 && extraRows.length === 1 && extraRows[0].option_in_stock) break;
      assert.ok(Date.now()<stop,'The customer catalog must recover without a reconciliation job');
      await delay(300);
    } while (true);
    assert.equal(dishRows[0].is_available,false);
    assert.equal(dishRows[0].item_in_stock,true);
    assert.equal(extraRows[0].is_available,false);
    const [prepared] = await rpc('customer_en','prepare_cart',{ p_restaurant_id:fixture(1),p_cart:[line] });
    assert.deepEqual(prepared.issues,[]);
    const [receipt] = await place();
    orderId=receipt.id;
    const [recovered] = await place();
    assert.equal(recovered.id,orderId);
    const ticket = await one('cook','orders',{id:'eq.'+orderId,select:'id,items,total_egp'});
    assert.equal(ticket.items[0].modifierChoices.filter(choice => choice.optionName==='2 × Cheese').length,1);
    assert.equal(ticket.items[0].lineTotalEgp,150);
    await rpc('customer_en','advance_order_status',{p_order_id:orderId,p_new_status:'cancelled',p_note:'Completed disposable restock acceptance'});
    const result = { orderId, dishAndOptionRecoverWithJobsStopped:true, manualOverrideClearedTimer:true,
      receiptCount:1, lineTotalEgp:ticket.items[0].lineTotalEgp, customerAndKitchenReadback:true };
    console.log('PASS signed dish and add-on restock through a background-job outage');
    return result;
  } finally {
    // Each cleanup is independent so a failed assertion cannot leave the local clock jobs disabled.
    const cleanup = await Promise.allSettled([item(true),option(true)]);
    sql('select cron.alter_job(jobid, active := true) from cron.job where ' + jobs);
    for (const result of cleanup) if (result.status==='rejected') throw result.reason;
  }
}
