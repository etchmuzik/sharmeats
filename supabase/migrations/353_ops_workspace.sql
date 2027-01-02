-- Read-only operations workspace. All results are scoped here, never in the browser alone.
set local lock_timeout='4s';

create function private.require_shift_operator() returns boolean
language plpgsql stable security definer set search_path='' as $$
declare r text:=public.auth_role()::text;
begin
  if auth.uid() is null or coalesce(r,'') not in ('admin','dispatcher')
    or public.ops_can('dispatch_orders') is not true then
    raise exception 'OPS_ACCESS_REQUIRED' using errcode='42501';
  end if;
  return r='admin';
end $$;
revoke all on function private.require_shift_operator() from public,anon,authenticated,service_role;

-- A ticket can appear in both lanes. Keep overdue promises separate from
-- unanswered offer notifications. Do not infer rider delay from missing GPS.
create function public.ops_shift_attention() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare admin boolean:=private.require_shift_operator(); report jsonb;
begin
  with urgent as materialized (
    select e.order_id id,e.short_code code,e.restaurant_name title,e.opened_at since_time,e.response_due_at due_at
    from public.order_ops_exception_queue() e
  ), delayed as materialized (
    select o.id,o.short_code code,d.name title,coalesce(o.scheduled_for,o.eta_at) since_time
    from public.orders o join public.drivers d on d.id=o.assigned_driver_id
    where o.status in ('accepted','preparing','ready','picked_up','out_for_delivery')
      and coalesce(o.scheduled_for,o.eta_at)<now()
      and (o.status in ('picked_up','out_for_delivery') or exists(
        select from public.order_assignments a where a.order_id=o.id and a.driver_id=d.id and a.status='accepted'))
  ), alerts as materialized (
    select distinct o.id,o.short_code code,a.driver_name title,a.deadline since_time
      from public.dispatch_offer_notification_issues() a
      join public.order_assignments x on x.id=a.offer_id join public.orders o on o.id=x.order_id
  )
  select jsonb_build_object(
    'checked_at',now(),
    'urgent',jsonb_build_object('count',(select count(*) from urgent),'oldest',(select min(since_time) from urgent),
      'items',coalesce((select jsonb_agg(r) from (select * from urgent order by due_at,id limit 8) r),'[]'::jsonb)),
    'delayed',jsonb_build_object('count',(select count(distinct o.assigned_driver_id) from delayed d join public.orders o on o.id=d.id),
      'oldest',(select min(since_time) from delayed),
      'items',coalesce((select jsonb_agg(r) from (select * from delayed order by since_time,id limit 8) r),'[]'::jsonb)),
    'alerts',jsonb_build_object('count',(select count(*) from alerts),'oldest',(select min(since_time) from alerts),
      'items',coalesce((select jsonb_agg(r) from (select * from alerts order by since_time,id limit 8) r),'[]'::jsonb))
  ) into report;
  if admin then
    report:=report||jsonb_build_object(
      'support',(select jsonb_build_object('count',count(*),'oldest',min(w.since)) from private.support_waiting w),
      'approvals',(select jsonb_build_object('count',count(*),'oldest',min(r.created_at))
        from public.restaurants r where r.onboarding_status='submitted' and not private.is_removed('restaurant',r.id))
    );
  end if;
  return report;
end $$;

-- Exact IDs, order codes (including closed orders), venue names and driver names.
-- No user addresses, phone numbers, payout data or delivery photos.
create function public.ops_find(p_term text,p_kind text,p_page int)
returns table(kind text,id uuid,title text,subtitle text,state text,placed_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare needle text:=lower(btrim(p_term));
begin
  perform private.require_shift_operator();
  if coalesce(length(needle),0) not between 2 and 96 or coalesce(p_kind,'') not in ('all','order','restaurant','rider')
    or p_page is null or p_page not between 0 and 100000 then
    raise exception 'INVALID_SEARCH' using errcode='23514';
  end if;
  return query
  with hits as (
    select 'order'::text k,o.id ref,o.short_code::text label,o.restaurant_name::text sub,
      o.status::text stage,o.placed_at stamp
      from public.orders o where p_kind in ('order','all')
        and (strpos(lower(o.short_code::text),needle)>0 or o.id::text=needle)
    union all
    select 'restaurant',r.id,r.name::text,r.zone::text,null,null from public.restaurants r
      where p_kind in ('restaurant','all') and (strpos(lower(r.name),needle)>0 or r.id::text=needle)
        and not private.is_removed('restaurant',r.id)
    union all
    select 'rider',d.id,d.name::text,d.home_zone::text,d.status::text,null from public.drivers d
      where p_kind in ('rider','all') and (strpos(lower(d.name),needle)>0 or d.id::text=needle)
        and not private.is_removed('driver',d.id)
  )
  select h.k,h.ref,h.label,h.sub,h.stage,h.stamp from hits h
    order by (h.ref::text=needle or lower(h.label)=needle) desc, h.stamp desc nulls last,h.label,h.ref,h.k
    limit 13 offset p_page*12;
end $$;

-- Use 254's cohort and evidenced arrival. A missing timestamp is not a late delivery.
create function public.ops_scorecard_orders(p_restaurant_id uuid,p_days integer,p_metric text,p_page integer)
returns table(id uuid,code text,stage text,placed_at timestamptz,promised_at timestamptz,arrival timestamptz,food_rating numeric)
language plpgsql stable security definer set search_path='' as $$
begin
  if private.require_shift_operator() is not true then raise exception 'ADMIN_REQUIRED' using errcode='42501'; end if;
  if p_restaurant_id is null or coalesce(p_days,0) not in (7,30,90) or
     coalesce(p_metric,'') not in ('all','rejected','cancelled','late','rating') or
     p_page is null or p_page not between 0 and 100000 then
    raise exception 'INVALID_FILTER' using errcode='23514';
  end if;
  return query with recent as (
    select o.id ref,o.short_code::text label,o.status::text stage,o.placed_at stamp,
      coalesce(o.scheduled_for,o.eta_at) promise,
      case when o.status='delivered' then coalesce(
        case when o.delivered_at between o.placed_at and now() then o.delivered_at end,
        (select min(e.created_at) from public.order_status_events e where e.order_id=o.id and e.status='delivered'
          and e.actor_id is not null and e.actor_role in ('driver','merchant_staff','admin','dispatcher')
          and e.created_at between o.placed_at and now())) end arrived,
      o.rating_food::numeric food
    from public.orders o where o.restaurant_id=p_restaurant_id
      and o.placed_at between now()-make_interval(days=>p_days) and now()
  )
  select r.ref,r.label,r.stage,r.stamp,r.promise,r.arrived,r.food from recent r
    where p_metric='all' or (p_metric in ('rejected','cancelled') and r.stage=p_metric)
      or (p_metric='late' and r.arrived>r.promise and r.promise>=r.stamp)
      or (p_metric='rating' and r.food<4)
    order by r.stamp desc,r.ref limit 13 offset p_page*12;
end $$;

revoke all on function public.ops_shift_attention(), public.ops_find(text,text,int),
  public.ops_scorecard_orders(uuid,int,text,int) from public,anon,authenticated,service_role;
grant execute on function public.ops_shift_attention(), public.ops_find(text,text,int),
  public.ops_scorecard_orders(uuid,int,text,int) to authenticated;
notify pgrst,'reload schema';
