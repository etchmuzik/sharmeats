import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function checkDispatchReceipts({ rpc, rows, fixture }) {
  // A newly placed ticket can be assigned manually and is still outside the
  // automatic dispatch sweep, so this test is independent of the driver timer.
  const [receipt] = await rpc('offer_customer','place_order',{
    p_restaurant_id:fixture(1),p_address_id:fixture(433),p_cart:[{item_id:fixture(21),quantity:1}],
    p_customer_phone:'+201000000000',p_payment_method:'cash_on_delivery',p_idempotency_key:randomUUID(),
  });
  const id = receipt.id;
  const key = randomUUID();
  const request = {p_request_id:key,p_order_id:id,p_driver_id:fixture(8),p_previous_offer_id:null};
  const read = actor => rpc(actor,'get_dispatch_offer_receipt',{p_request_id:key});
  const write = (body,discard=false) => rpc('ops','dispatch_offer_driver_once',body,discard);
  const assignments = () => rows('ops','order_assignments',{order_id:'eq.'+id,select:'id,status,driver_id'});
  try {
    assert.deepEqual(await read('ops'),[]);
    await write(request,true); // discard the acknowledged response body after commit
    const [recorded] = await read('ops');
    assert.equal(recorded.status,'offered');
    assert.equal(recorded.order_id,id);
    assert.equal(recorded.driver_id,request.p_driver_id);
    assert.equal(recorded.request_id,key);
    assert.deepEqual(await read('support_admin'),[]);
    assert.deepEqual(await read('offer_customer'),[]);
    await rpc('driver_a','driver_respond',{p_assignment_id:recorded.assignment_id,p_accept:false});
    const [declined] = await write(request);
    assert.equal(declined.assignment_id,recorded.assignment_id);
    assert.equal(declined.status,'rejected');
    await assert.rejects(write({...request,p_driver_id:fixture(9)}),/DISPATCH_REQUEST_CHANGED/);
    assert.equal((await assignments()).length,1);
    const [replacement] = await write({...request,p_request_id:randomUUID(),p_driver_id:fixture(9)});
    assert.notEqual(replacement.assignment_id,recorded.assignment_id);
    await rpc('driver_b','driver_respond',{p_assignment_id:replacement.assignment_id,p_accept:true});
    assert.deepEqual(await read('ops'),[declined]);
    assert.equal((await assignments()).length,2);
    console.log('PASS lost operator response, actor-private receipt and declined offer replay without a second dispatch');
    return {orderId:id,lostResponseRecovered:true,originalStatus:'rejected',assignmentsAfterReplay:1,replacementExplicit:true};
  } finally {
    await rpc('ops','advance_order_status',{p_order_id:id,p_new_status:'cancelled',p_note:'Completed disposable dispatch receipt acceptance'});
  }
}
