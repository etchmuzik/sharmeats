-- The order captured its promised delivery time and estimated lead time at
-- checkout. A null promise requests dispatch as soon as the order is eligible.
create function public.dispatch_offer_at(p_scheduled_for timestamptz,p_sla_minutes integer)
returns timestamptz language sql immutable parallel safe set search_path='' as $$
 select p_scheduled_for - make_interval(mins=>greatest(0,coalesce(p_sla_minutes,30)))
$$;
revoke all on function public.dispatch_offer_at(timestamptz,integer) from public,anon;
grant execute on function public.dispatch_offer_at(timestamptz,integer) to authenticated,service_role;

-- Add the clock predicate to the four existing locked authorities. Replaying a
-- previously recorded decision remains a read. Expiring an unanswered offer
-- still releases its reservation but cannot cause an early replacement offer.
do $migration$
declare def text; marker text;
begin
 def:=pg_get_functiondef('public.dispatch_sweep()'::regprocedure);
 marker:='where o.item_recovery_id is null and o.status';
 if strpos(def,marker)=0 then raise exception 'Unknown dispatch candidate authority'; end if;
 execute replace(def,marker,'where (o.scheduled_for is null or public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)<=statement_timestamp()) and o.item_recovery_id is null and o.status');

 def:=pg_get_functiondef('public.auto_assign_order(uuid)'::regprocedure);
 marker:='if v_order.item_recovery_id is not null then return null; end if;';
 if strpos(def,marker)=0 then raise exception 'Unknown automatic offer authority'; end if;
 execute replace(def,marker,marker||$guard$
  if public.dispatch_offer_at(v_order.scheduled_for,v_order.sla_minutes)>clock_timestamp() then return null; end if;$guard$);

 def:=pg_get_functiondef('public.assign_driver(uuid,uuid)'::regprocedure);
 -- The hosted function and the clean-install copy have the same capacity
 -- check but different comments. Keep existing-offer replays ahead of it.
 marker:='  select * into v_cap from public.driver_cod_capacity(p_driver_id, p_order_id);';
 if strpos(def,'v_previous = p_driver_id and exists')=0
    or strpos(def,marker)<=strpos(def,'v_previous = p_driver_id and exists')
    or (length(def)-length(replace(def,marker,'')))<>length(marker) then
   raise exception 'Unknown manual offer authority';
 end if;
 execute replace(def,marker,$guard$  if public.dispatch_offer_at(v_order.scheduled_for,v_order.sla_minutes)>clock_timestamp() then
    raise exception 'SCHEDULED_DISPATCH_NOT_DUE' using errcode='23514';
  end if;

$guard$||marker);

 def:=pg_get_functiondef('public.driver_respond(uuid,boolean)'::regprocedure);
 marker:='  update public.order_assignments set status=''accepted'', responded_at=now() where id=offer.id;';
 if strpos(def,marker)=0 or strpos(def,'OFFER_EXPIRED')=0 then raise exception 'Unknown driver acceptance authority'; end if;
 execute replace(def,marker,$guard$  if public.dispatch_offer_at(delivery.scheduled_for,delivery.sla_minutes)>clock_timestamp() then
    raise exception 'SCHEDULED_DISPATCH_NOT_DUE' using errcode='23514';
  end if;

$guard$||marker);
end $migration$;

-- The stuck report feeds both the dispatch board and the operational incident
-- reconciler. Keep the original ten/fifteen minute waiting periods relative
-- to the time a driver could actually have been offered the delivery.
create or replace function private.dispatch_stuck_rows()
returns table(shape text,order_id uuid,status text,age_minutes numeric,detail text)
language sql stable security definer set search_path='' as $$
 with active as (
   select o.id,o.status,o.assigned_driver_id,o.scheduled_for,
          public.dispatch_offer_at(o.scheduled_for,o.sla_minutes) as offer_at,
          greatest(o.placed_at,public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)) as since
   from public.orders o where o.status in ('placed','accepted','preparing','ready')
 )
 select 'undispatched',o.id,o.status::text,round(extract(epoch from(now()-o.since))/60,1),'live order with no driver assigned'
   from active o where o.status<>'placed' and o.assigned_driver_id is null and o.since<now()-interval '10 minutes'
 union all
 select 'offer_churn',o.id,o.status::text,round(extract(epoch from(now()-o.since))/60,1),
   're-offered '||count(a.id)::text||' times, never accepted'
   from active o join public.order_assignments a on a.order_id=o.id and (o.offer_at is null or a.assigned_at>=o.offer_at)
   where o.status<>'placed' and o.since<now()-interval '10 minutes'
     and not exists(select from public.order_assignments acc where acc.order_id=o.id and acc.status='accepted')
   group by o.id,o.status,o.since having count(a.id)>=3
 union all
 select 'stale_offer',o.id,o.status::text,round(extract(epoch from(now()-greatest(a.assigned_at,o.offer_at)))/60,1),
    'offer outstanding with no response'
   from active o join public.order_assignments a on a.order_id=o.id and a.status='offered'
   where greatest(a.assigned_at,o.offer_at)<now()-interval '15 minutes'
$$;

do $migration$
declare def text; marker text;
begin
 def:=pg_get_functiondef('private.sync_order_ops_exceptions()'::regprocedure);
 marker:='where o.fulfillment_type=''platform'' and (o.scheduled_for is null or o.scheduled_for <= now()) and o.status';
 if strpos(def,marker)=0 or strpos(def,'greatest(o.placed_at,o.scheduled_for)+interval ''10 minutes''')=0
   or strpos(def,'(o.scheduled_for is null or o.scheduled_for<=statement_timestamp()) and not exists')=0 then raise exception 'Unknown dispatch incident authority';end if;
 def:=replace(def,marker,'where o.fulfillment_type=''platform'' and o.status');
 def:=replace(def,'greatest(o.placed_at,o.scheduled_for)+interval ''10 minutes''','greatest(o.placed_at,public.dispatch_offer_at(o.scheduled_for,o.sla_minutes))+interval ''10 minutes''');
 execute replace(def,'(o.scheduled_for is null or o.scheduled_for<=statement_timestamp()) and not exists',
   '(o.scheduled_for is null or public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)<=statement_timestamp()) and not exists');

 -- A reschedule can defer an existing dispatch incident. Keep independently
 -- active stock, kitchen, restaurant confirmation and handoff checks intact.
 def:=pg_get_functiondef('private.order_ops_recovered(uuid,text[])'::regprocedure);
 marker:='and (not exists(select from unnest(p_reasons) r where r not in';
 if strpos(def,marker)=0 then raise exception 'Unknown dispatch resolution authority';end if;
 execute replace(def,marker,'and (coalesce(public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)>statement_timestamp(),false) or not exists(select from unnest(p_reasons) r where r not in');
 def:=pg_get_functiondef('public.get_my_order_recovery(uuid)'::regprocedure);
 marker:='or (e.reasons && array[''undispatched'',''stale_offer'',''offer_churn''] and not exists';
 if strpos(def,marker)=0 then raise exception 'Unknown dispatch tracking authority';end if;
 execute replace(def,marker,'or (e.reasons && array[''undispatched'',''stale_offer'',''offer_churn''] and o.status in (''accepted'',''preparing'',''ready'')
       and (o.scheduled_for is null or public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)<=statement_timestamp()) and not exists');

 -- Legacy aggregate paging counts dispatch and restaurant acknowledgment
 -- separately. Scheduled restaurant confirmation still follows the promise.
 def:=pg_get_functiondef('public.dispatch_watchdog()'::regprocedure);
 marker:='and o.assigned_driver_id is null'||chr(10)||'     and o.placed_at < now()';
 if strpos(def,marker)=0 or strpos(def,'where o.status = ''placed'''||chr(10)||'     and o.placed_at < now()')=0 then raise exception 'Unknown aggregate dispatch watchdog';end if;
 def:=replace(def,marker,'and o.assigned_driver_id is null and greatest(o.placed_at,public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)) < now()');
 execute replace(def,'where o.status = ''placed'''||chr(10)||'     and o.placed_at < now()','where o.status = ''placed'' and greatest(o.placed_at,o.scheduled_for) < now()');
end $migration$;
notify pgrst,'reload schema';
