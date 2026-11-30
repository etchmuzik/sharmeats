import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Independent signed, freshly registered account. Five completed attempts all
// count toward its 24-hour COD order limit, even after legitimate cancellation.
export async function checkNewBuyerLimit({ rpc, rows, fixture }) {
  const who='cap_customer';
  const firstKey=randomUUID();
  const place=key=>rpc(who,'place_order',{p_restaurant_id:fixture(1),p_address_id:fixture(435),
    p_cart:[{item_id:fixture(21),quantity:1}],p_customer_phone:'+201000000000',
    p_payment_method:'cash_on_delivery',p_idempotency_key:key});
  const receipts=[];
  for (let index=0;index<5;index++) {
    const [order]=await place(index===0?firstKey:randomUUID());
    receipts.push(order.id);
    await rpc(who,'advance_order_status',{p_order_id:order.id,p_new_status:'cancelled',p_note:'Disposable new-account limit regression'});
  }
  await assert.rejects(place(randomUUID()),/NEW_USER_ORDER_LIMIT/);
  assert.equal((await place(firstKey))[0].id,receipts[0]);
  assert.equal((await rows(who,'orders',{address_id:'eq.'+fixture(435),select:'id'})).length,5);
  console.log('PASS first-day COD cap and recovery of a previously committed receipt');
  return {confirmedReceipts:5,sixthRequest:'NEW_USER_ORDER_LIMIT',replayedOriginal:true};
}
