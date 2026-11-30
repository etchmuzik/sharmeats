-- Keep the public result shape and the effective MFA-aware permission checks.
-- Booking acceptance, observed kitchen work and promised delivery are distinct.
create or replace function public.restaurant_scorecard(p_restaurant_id uuid,p_days integer default 30)
returns table(restaurant_id uuid,window_days integer,orders integer,accepted integer,rejected integer,cancelled integer,delivered integer,
 acceptance_rate numeric,reject_rate numeric,cancel_rate numeric,on_time_rate numeric,avg_prep_minutes numeric,avg_food_rating numeric)
language plpgsql stable security definer set search_path='' as $$
declare days integer:=greatest(1,coalesce(p_days,30));
begin
 if auth.uid() is null or not(coalesce(public.auth_role()::text,'')='admin' or coalesce(public.is_merchant_staff(p_restaurant_id),false)) then
   raise exception 'NOT_AUTHORIZED' using errcode='23514';end if;
 return query
 with cohort as materialized (
   select o.id,o.placed_at,o.status,o.accepted_at,o.delivered_at,o.scheduled_for,o.eta_at,o.rating_food
   from public.orders o where o.restaurant_id=p_restaurant_id and o.placed_at>=now()-make_interval(days=>days) and o.placed_at<=now()
 ), observed as materialized (
   select e.order_id,e.status,e.created_at,e.actor_role,e.actor_id
   from public.order_status_events e join cohort o on o.id=e.order_id
   where e.status in ('accepted','preparing','ready','delivered') and e.created_at between o.placed_at and now()
 ), events as (
   select e.order_id,bool_or(e.status='accepted' or (e.status in ('preparing','ready') and e.actor_id is not null
     and e.actor_role in ('merchant_staff','admin','dispatcher'))) as accepted_event,
     min(e.created_at) filter(where e.status='preparing' and e.actor_id is not null and e.actor_role in ('merchant_staff','admin','dispatcher')) as work_started,
     min(e.created_at) filter(where e.status='delivered' and e.actor_id is not null and e.actor_role in ('driver','merchant_staff','admin','dispatcher')) as delivery_event
   from observed e group by e.order_id
 ), measured as (
   select o.status,o.rating_food,
     (coalesce(ev.accepted_event,false) or coalesce(o.accepted_at between o.placed_at and now(),false)
       or o.status in ('accepted','preparing','ready','picked_up','out_for_delivery','delivered')) as booked,
     ev.work_started,ready.work_ready,
     case when o.status='delivered' then coalesce(case when o.delivered_at between o.placed_at and now() then o.delivered_at end,ev.delivery_event) end as arrival,
     coalesce(o.scheduled_for,o.eta_at) as promised_at,o.placed_at
   from cohort o left join events ev on ev.order_id=o.id
   left join lateral (select min(e.created_at) as work_ready from public.order_status_events e
      where e.order_id=o.id and e.status='ready' and e.actor_id is not null and e.actor_role in ('merchant_staff','admin','dispatcher')
        and e.created_at between ev.work_started and now()) ready on ev.work_started is not null
 )
 select p_restaurant_id,days,count(*)::int,count(*) filter(where m.booked)::int,count(*) filter(where m.status='rejected')::int,
   count(*) filter(where m.status='cancelled')::int,count(*) filter(where m.status='delivered')::int,
   round(count(*) filter(where m.booked)::numeric/nullif(count(*) filter(where m.booked or m.status='rejected'),0),3),
   round(count(*) filter(where m.status='rejected')::numeric/nullif(count(*),0),3),
   round(count(*) filter(where m.status='cancelled')::numeric/nullif(count(*),0),3),
   round(avg((m.arrival<=m.promised_at)::int) filter(where m.arrival is not null and m.promised_at>=m.placed_at),3),
   round(avg(extract(epoch from (m.work_ready-m.work_started))/60),1),round(avg(m.rating_food),2)
 from measured m;
end $$;
comment on function public.restaurant_scorecard(uuid,integer) is
 'Booking acceptance uses distinct decided orders. Preparation is verified kitchen-start to ready elapsed time. On-time compares known arrival and the saved delivery promise. Existing admin MFA and merchant scope apply.';
notify pgrst,'reload schema';
