-- A kitchen target belongs to the order. Editing tomorrow's prep estimate
-- must not rewrite what was promised to a buyer who has already checked out.
alter table public.orders add column kitchen_prep_minutes integer check(kitchen_prep_minutes>=0),
  add column kitchen_start_at timestamptz,add column kitchen_ready_by timestamptz;

create function private.checkout_prep_minutes(base_minutes integer,busy_until timestamptz,busy_extra integer,quoted_at timestamptz)
returns integer language sql immutable parallel safe set search_path='' as $$
 select coalesce(base_minutes,30)+case when busy_until>quoted_at then coalesce(busy_extra,0) else 0 end
$$;
revoke all on function private.checkout_prep_minutes(integer,timestamptz,integer,timestamptz) from public,anon,authenticated;

-- Reuse the same helper inside the real ETA estimator. place_order locks the
-- restaurant before this estimate, and now() is constant over its transaction.
do $$
declare def text:=pg_get_functiondef('public.delivery_feasibility(uuid,geography)'::regprocedure);
 marker text:=$prep$prep_time_high
           + case when busy_until is not null and busy_until > now()
                  then coalesce(busy_extra_minutes, 0) else 0 end$prep$;
begin
 if strpos(def,marker)=0 then raise exception 'Unknown checkout preparation estimate'; end if;
 execute replace(def,marker,'private.checkout_prep_minutes(prep_time_high,busy_until,busy_extra_minutes,now())');
end $$;

create function private.capture_kitchen_plan() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
   select least(greatest(0,new.sla_minutes),greatest(0,private.checkout_prep_minutes(r.prep_time_high,r.busy_until,r.busy_extra_minutes,now())))
     into new.kitchen_prep_minutes from public.restaurants r where r.id=new.restaurant_id;
 else
   new.kitchen_prep_minutes:=old.kitchen_prep_minutes;
 end if;
 if new.kitchen_prep_minutes is null then
   -- An order predating the snapshot cannot acquire a historical duration
   -- from today's restaurant settings, including on a later ordinary edit.
   new.kitchen_start_at:=null;new.kitchen_ready_by:=null;
 else
   new.kitchen_start_at:=greatest(new.placed_at,public.dispatch_offer_at(new.scheduled_for,new.sla_minutes));
   new.kitchen_ready_by:=greatest(new.kitchen_start_at,least(new.scheduled_for,new.kitchen_start_at+make_interval(mins=>new.kitchen_prep_minutes)));
   if new.scheduled_for is not null then new.eta_at:=new.scheduled_for;
   elsif tg_op='UPDATE' and old.scheduled_for is not null then
     new.eta_at:=new.placed_at+make_interval(mins=>greatest(0,new.sla_minutes));
   end if;
 end if;
 return new;
end $$;
revoke all on function private.capture_kitchen_plan() from public,anon,authenticated;
create trigger capture_order_kitchen_plan before insert or update of scheduled_for,sla_minutes,placed_at,kitchen_prep_minutes,kitchen_start_at,kitchen_ready_by on public.orders
for each row execute function private.capture_kitchen_plan();

create or replace function private.kitchen_work_open(o public.orders) returns boolean language sql stable set search_path='' as $$
 select coalesce(o.status in ('accepted','preparing')
   and (o.payment_method='cash_on_delivery' or (o.payment_method='card' and o.payment_status='paid'))
   and coalesce(o.kitchen_start_at,o.scheduled_for,'-infinity'::timestamptz)<=statement_timestamp() and o.item_recovery_id is null
   and not exists(select from private.order_handoff_issues i where i.order_id=o.id and i.kind='restaurant_closed'
     and i.resolved_at is null and private.handoff_current(i,o)),false)
$$;

create or replace function private.kitchen_progress_candidates() returns table(order_id uuid,shape text,detected_at timestamptz)
language sql stable set search_path='' as $$
 with tuning as materialized (
   select private.kitchen_progress_recovery_enabled() as enabled,
     make_interval(secs=>greatest(1,coalesce((select case when value #>> '{}' ~ '^[0-9]{1,9}$' then (value #>> '{}')::int end
       from public.platform_settings where key='auto_advance_after_seconds'),240))) as grace
 ), active as (
   select o.id,o.status,case when o.status='accepted' then 'kitchen_start_overdue' else 'kitchen_ready_overdue' end as reason,
     o.scheduled_for,o.kitchen_start_at,o.kitchen_ready_by,o.kitchen_prep_minutes,r.prep_time_high,
     greatest(o.accepted_at,o.placed_at,
       (select max(s.created_at) from public.order_status_events s where s.order_id=o.id and s.status=o.status)) as stage_since,
     greatest((select max(p.decided_at) from private.order_item_recoveries p where p.order_id=o.id and p.status='approved'),
       (select max(i.resolved_at) from private.order_handoff_issues i where i.order_id=o.id and i.kind='restaurant_closed')) as hold_released_at,
     e.reasons,e.opened_at,t.enabled,t.grace
   from public.orders o join public.restaurants r on r.id=o.restaurant_id cross join tuning t
   left join private.order_ops_exceptions e on e.order_id=o.id and e.resolved_at is null
   where o.status in ('accepted','preparing') and (t.enabled or e.order_id is not null) and private.kitchen_work_open(o)
 ), deadlines as materialized (
   select a.*,case
     when a.kitchen_prep_minutes is null then greatest(a.scheduled_for,a.stage_since,a.hold_released_at)+
       case when a.status='preparing' then greatest(a.grace,make_interval(mins=>greatest(0,a.prep_time_high))) else a.grace end
     when a.status='accepted' then greatest(a.kitchen_start_at,a.stage_since,a.hold_released_at)+a.grace
     else greatest(a.kitchen_ready_by,a.stage_since+a.grace,
       a.hold_released_at+greatest(a.grace,make_interval(mins=>a.kitchen_prep_minutes)))
     end as due from active a
 ), new_cases as (
   select a.id,a.reason,a.due from deadlines a where a.enabled and a.due<=statement_timestamp() and not coalesce(a.reason=any(a.reasons),false)
   order by a.due,a.id limit 50
 )
 select a.id,a.reason,a.opened_at from deadlines a where a.reason=any(a.reasons)
 union all select n.id,n.reason,n.due from new_cases n
$$;
notify pgrst,'reload schema';
