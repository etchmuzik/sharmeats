-- A timer can request a kitchen update. Only authoritative workflow actions
-- can put a ticket into preparation or assert that the food is ready.
create function private.kitchen_progress_recovery_enabled() returns boolean
language sql stable set search_path='' as $$
 select coalesce((select value='true'::jsonb from public.platform_settings where key='auto_advance_enabled'),false)
$$;

create function private.kitchen_work_open(o public.orders) returns boolean language sql stable set search_path='' as $$
 select coalesce(o.status in ('accepted','preparing')
   and (o.payment_method='cash_on_delivery' or (o.payment_method='card' and o.payment_status='paid'))
   and (o.scheduled_for is null or o.scheduled_for<=statement_timestamp()) and o.item_recovery_id is null
   and not exists(select from private.order_handoff_issues i where i.order_id=o.id and i.kind='restaurant_closed'
     and i.resolved_at is null and private.handoff_current(i,o)),false)
$$;

create function private.kitchen_progress_candidates()
returns table(order_id uuid,shape text,detected_at timestamptz)
language sql stable set search_path='' as $$
 with tuning as materialized (
   select private.kitchen_progress_recovery_enabled() as enabled,
     make_interval(secs=>greatest(1,coalesce((select case when value #>> '{}' ~ '^[0-9]{1,9}$' then (value #>> '{}')::int end
       from public.platform_settings where key='auto_advance_after_seconds'),240))) as grace
 ), active as materialized (
   select o.id,o.status,case when o.status='accepted' then 'kitchen_start_overdue' else 'kitchen_ready_overdue' end as reason,
     greatest(o.scheduled_for,o.accepted_at,o.placed_at,
       (select max(s.created_at) from public.order_status_events s where s.order_id=o.id and s.status=o.status),
       (select max(p.decided_at) from private.order_item_recoveries p where p.order_id=o.id and p.status='approved'),
       (select max(i.resolved_at) from private.order_handoff_issues i where i.order_id=o.id and i.kind='restaurant_closed')
     ) + case when o.status='preparing' then greatest(t.grace,make_interval(mins=>greatest(0,r.prep_time_high))) else t.grace end as due,
     e.reasons,e.opened_at,t.enabled
   from public.orders o join public.restaurants r on r.id=o.restaurant_id cross join tuning t
   left join private.order_ops_exceptions e on e.order_id=o.id and e.resolved_at is null
   where o.status in ('accepted','preparing') and (t.enabled or e.order_id is not null)
     and private.kitchen_work_open(o)
 ), new_cases as (
   select a.id,a.reason,a.due from active a where a.enabled and a.due<=statement_timestamp()
     and not coalesce(a.reason=any(a.reasons),false) order by a.due,a.id limit 50
 )
 -- Retain an open cause even if the setting is later disabled or the grace
 -- changes. The bounded batch is reserved for newly eligible orders.
 select a.id,a.reason,a.opened_at from active a where a.reason=any(a.reasons)
 union all select n.id,n.reason,n.due from new_cases n
$$;
revoke all on function private.kitchen_progress_recovery_enabled(),private.kitchen_work_open(public.orders),private.kitchen_progress_candidates() from public,anon,authenticated;

do $migration$
declare sync_def text:=pg_get_functiondef('private.sync_order_ops_exceptions()'::regprocedure);
 recovered text:=pg_get_functiondef('private.order_ops_recovered(uuid,text[])'::regprocedure);
 owner_def text:=pg_get_functiondef('private.assign_handoff_ops_owner()'::regprocedure);
 marker text:='  ), candidates as (';
begin
 if strpos(sync_def,marker)=0 or strpos(recovered,'select not exists(select from private.delivery_photo_reviews r')=0
   or strpos(recovered,'''item_refund_review'',''item_cancelled''')=0
   or strpos(owner_def,'''customer_unreachable'',''restaurant_closed''')=0 then raise exception 'Unknown kitchen exception authority';end if;
 execute replace(sync_def,marker,$symptoms$    union all
    select k.order_id,k.shape,k.detected_at from private.kitchen_progress_candidates() k
    union all
    -- A momentary gap in dispatch-watchdog symptoms does not confirm a driver.
    -- Preserve existing dispatch causes until the current driver actually accepted.
    select e.order_id,prior.shape,e.opened_at from private.order_ops_exceptions e join public.orders o on o.id=e.order_id
      cross join lateral unnest(e.reasons) prior(shape)
      where e.resolved_at is null and prior.shape in ('undispatched','stale_offer','offer_churn') and o.status in ('accepted','preparing','ready')
        and (o.scheduled_for is null or o.scheduled_for<=statement_timestamp()) and not exists(
          select from public.order_assignments a where a.order_id=o.id and a.driver_id=o.assigned_driver_id and a.status='accepted')
$symptoms$||marker);
 recovered:=replace(recovered,'select not exists(select from private.delivery_photo_reviews r',
   'select not (private.kitchen_work_open(o) and ((''kitchen_start_overdue''=any(p_reasons) and o.status=''accepted'') or (''kitchen_ready_overdue''=any(p_reasons) and o.status=''preparing'')))
    and not exists(select from private.delivery_photo_reviews r');
 execute replace(recovered,'''item_refund_review'',''item_cancelled''','''kitchen_start_overdue'',''kitchen_ready_overdue'',''item_refund_review'',''item_cancelled''');
 execute replace(owner_def,'''customer_unreachable'',''restaurant_closed''','''kitchen_start_overdue'',''kitchen_ready_overdue'',''customer_unreachable'',''restaurant_closed''');
end $migration$;

create or replace function public.get_my_order_recovery(p_order_id uuid)
returns table(stage text,opened_at timestamptz) language sql stable security definer set search_path='' as $$
 select case when 'restaurant_confirmation'=any(e.reasons) and private.restaurant_ack_pending(o.id,o.status::text) then 'restaurant_confirmation'
   when private.kitchen_work_open(o) and ((o.status='accepted' and 'kitchen_start_overdue'=any(e.reasons)) or
        (o.status='preparing' and 'kitchen_ready_overdue'=any(e.reasons))) then 'kitchen_progress'
   else 'driver_assignment' end,e.opened_at
 from private.order_ops_exceptions e join public.orders o on o.id=e.order_id
 where o.id=p_order_id and o.user_id=auth.uid() and e.resolved_at is null and not private.order_ops_recovered(o.id,e.reasons)
   and (('restaurant_confirmation'=any(e.reasons) and private.restaurant_ack_pending(o.id,o.status::text))
     or (private.kitchen_work_open(o) and ((o.status='accepted' and 'kitchen_start_overdue'=any(e.reasons)) or (o.status='preparing' and 'kitchen_ready_overdue'=any(e.reasons))))
     or (e.reasons && array['undispatched','stale_offer','offer_churn'] and not exists(select from public.order_assignments a
       where a.order_id=o.id and a.driver_id=o.assigned_driver_id and a.status='accepted')))
$$;

-- Queue one existing, localized, role-scoped ticket notification per cause
-- and episode. The order's status and ready_at are never written here.
create function private.notify_overdue_kitchen_ticket() returns trigger language plpgsql security definer set search_path='' as $$
declare reason text; recipients uuid[]; before_reasons text[]:='{}';
begin
 if new.resolved_at is not null then return null; end if;
 if tg_op='UPDATE' and new.episode=old.episode then before_reasons:=old.reasons; end if;
 foreach reason in array array['kitchen_start_overdue','kitchen_ready_overdue'] loop
   if reason=any(new.reasons) and not reason=any(before_reasons) then
     select array_agg(distinct m.profile_id) into recipients from public.orders o join public.merchant_staff m on m.restaurant_id=o.restaurant_id
       join public.users u on u.id=m.profile_id and not u.is_blocked where o.id=new.order_id;
     if cardinality(recipients)>0 then
       perform public.enqueue_push(p_event=>'merchant_ticket_update',p_order_id=>new.order_id,p_recipient_user_ids=>recipients,
          p_idempotency_key=>'merchant_ticket_update:'||new.order_id::text||':'||new.episode::text||':'||reason,
          p_route=>'/order/'||new.order_id::text,p_expires_in=>interval '30 minutes');
     end if;
   end if;
 end loop;
 return null;
end $$;
revoke all on function private.notify_overdue_kitchen_ticket() from public,anon,authenticated;
create trigger notify_overdue_kitchen_ticket after insert or update of reasons,episode on private.order_ops_exceptions
 for each row execute function private.notify_overdue_kitchen_ticket();

-- Keep existing callers and the scheduled job. Its integer return still
-- counts automatic status transitions: kitchen timeouts always return zero.
create or replace function public.auto_advance_sweep() returns int language plpgsql security definer set search_path='' as $$
begin
 if private.kitchen_progress_recovery_enabled() then perform private.sync_order_ops_exceptions(); end if;
 return 0;
end $$;
comment on function public.auto_advance_sweep() is 'A configured kitchen timeout opens an owned dispatch exception and asks the kitchen for an update. Zero automatic preparation or ready transitions.';
revoke all on function public.auto_advance_sweep() from public,anon,authenticated;
notify pgrst,'reload schema';
