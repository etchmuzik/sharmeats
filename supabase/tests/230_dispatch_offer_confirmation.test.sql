\set ON_ERROR_STOP on
begin;
\ir 230_order_dispatch_fixture.sql
insert into orders(id,status,rider) values ('abc00000-0000-0000-0000-000000000001','ready','{"old":"pending"}');
\ir ../migrations/230_dispatch_offer_confirmation.sql

do $$
declare
  a uuid := '10000000-0000-0000-0000-000000000001'; b uuid := '10000000-0000-0000-0000-000000000002';
  o uuid := 'abc00000-0000-0000-0000-000000000001'; first_offer uuid; next_offer uuid; expired_offer uuid;
begin
  if (select rider is not null from orders where id=o) then raise exception 'legacy unaccepted rider still visible'; end if;
  insert into drivers values(a,a,'online',true,true),(b,b,'online',true,true);
  insert into platform_settings values('dispatch_mode','"auto"');
  perform set_config('test.uid',a::text,true),set_config('test.role','dispatcher',true);
  perform dispatch_offer_driver(o,a,null);
  perform dispatch_offer_driver(o,a,null);
  select id into strict first_offer from order_assignments where order_id=o;
  if (select rider is not null from orders where id=o) then raise exception 'unconfirmed rider published'; end if;

  perform set_config('test.role','driver',true);
  begin
    perform advance_order_status(o,'picked_up',null);
    raise exception 'pickup before offer acceptance';
  exception when check_violation then if sqlerrm <> 'ASSIGNMENT_NOT_ACCEPTED' then raise; end if; end;
  perform driver_respond(first_offer,false);
  perform driver_respond(first_offer,false);
  if dispatch_sweep() <> 1 then raise exception 'automatic re-offer missing'; end if;
  select id into strict next_offer from order_assignments where order_id=o and driver_id=b and status='offered';
  perform driver_respond(first_offer,false); -- late replay after re-offer
  if (select assigned_driver_id is distinct from b or rider is not null from orders where id=o) then
    raise exception 'decline replay changed the second offer'; end if;

  perform set_config('test.uid',b::text,true);
  update order_assignments set offer_expires_at=now() where id=next_offer;
  begin
    perform driver_respond(next_offer,true);
    raise exception 'accepted an expired offer';
  exception when check_violation then if sqlerrm <> 'OFFER_EXPIRED' then raise; end if; end;
  update platform_settings set value='"manual"' where key='dispatch_mode';
  perform dispatch_sweep();
  if (select status <> 'expired' from order_assignments where id=next_offer) or
     (select assigned_driver_id is not null or rider is not null from orders where id=o) then raise exception 'expiry did not clear pending rider'; end if;

  perform set_config('test.role','dispatcher',true);
  perform assign_driver(o,b);
  select id into strict next_offer from order_assignments where order_id=o and status='offered';
  perform set_config('test.role','driver',true);
  perform driver_respond(next_offer,true);
  perform driver_respond(next_offer,true);
  if (select rider is distinct from rider_snapshot(b) from orders where id=o) or (select count(*) from push_log) <> 1 then
    raise exception 'accepted rider or repeat-safe confirmation incorrect'; end if;

  insert into order_assignments(order_id,driver_id,status,offer_expires_at) values(o,a,'offered',null) returning id into expired_offer;
  perform dispatch_sweep();
  if (select status <> 'expired' from order_assignments where id=expired_offer) or
     (select assigned_driver_id is distinct from b or rider is distinct from rider_snapshot(b) from orders where id=o) then
    raise exception 'older overdue offer displaced the accepted rider'; end if;
  perform set_config('test.role','dispatcher',true);
  begin
    perform dispatch_offer_driver(o,a,next_offer);
    raise exception 'stale dispatcher action overwrote accepted rider';
  exception when check_violation then if sqlerrm <> 'OFFER_CHANGED' then raise; end if; end;
  perform set_config('test.role','driver',true);
  perform advance_order_status(o,'picked_up',null);
  perform set_config('test.role','dispatcher',true);
  begin
    perform assign_driver(o,a);
    raise exception 'created pickup offer after handoff';
  exception when check_violation then if sqlerrm <> 'ORDER_NOT_ASSIGNABLE' then raise; end if; end;

  insert into orders(id,status,fulfillment_type) values(gen_random_uuid(),'ready','self_delivery');
  insert into orders(id,status,payment_method) values(gen_random_uuid(),'ready','card');
  update platform_settings set value='"auto"' where key='dispatch_mode';
  if dispatch_sweep() <> 0 then raise exception 'routed self-delivery or unpaid card order'; end if;
end $$;
rollback;
