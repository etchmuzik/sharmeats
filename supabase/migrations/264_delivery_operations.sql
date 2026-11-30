-- Operator fleet reporting. Membership changes are effective-dated so moving a
-- driver never transfers a past delivery or cash movement to the new company.
create table public.delivery_companies (
  id uuid primary key default gen_random_uuid() check (id <> '00000000-0000-0000-0000-000000000000'),
  name text not null check (name = btrim(name) and length(name) between 1 and 120),
  commission_percent numeric(5,2) check (commission_percent between 0 and 100)
);
create unique index delivery_companies_name on public.delivery_companies(lower(name));

create table public.driver_company_history (
  driver_id uuid not null references public.drivers(id) on delete cascade,
  effective_at timestamptz not null,
  company_id uuid references public.delivery_companies(id) on delete restrict,
  primary key (driver_id, effective_at)
);
alter table public.delivery_companies enable row level security;
alter table public.driver_company_history enable row level security;
revoke all on public.delivery_companies, public.driver_company_history from public, anon, authenticated;
grant select,insert,update on public.delivery_companies to service_role;
grant select,insert on public.driver_company_history to service_role;

create function private.driver_company_at(p_driver_id uuid, p_at timestamptz) returns uuid
language sql stable set search_path = public, pg_temp as $$
  select h.company_id from public.driver_company_history h
   where h.driver_id = p_driver_id and h.effective_at <= p_at
   order by h.effective_at desc limit 1;
$$;
revoke all on function private.driver_company_at(uuid,timestamptz) from public, anon, authenticated;

-- Some installations predate the central admin MFA upgrade. Both the
-- commercial controls and staff report explicitly enforce a verified AAL2 admin.
create function private.require_delivery_admin() returns void
language plpgsql stable set search_path=public,pg_temp as $$
begin
  perform public.require_admin();
  if not coalesce(public.has_verified_mfa_factor(auth.uid()),false) then raise exception 'MFA_ENROLLMENT_REQUIRED'; end if;
  if public.auth_aal() is distinct from 'aal2' then raise exception 'MFA_REQUIRED'; end if;
  if not public.ops_can('manage_operations') then raise exception 'NOT_AUTHORIZED'; end if;
end;
$$;
revoke all on function private.require_delivery_admin() from public,anon,authenticated;

create function public.save_delivery_company(p_name text, p_commission_percent numeric, p_id uuid default null)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  perform private.require_delivery_admin();
  if p_commission_percent is not null and (p_commission_percent not between 0 and 100
      or round(p_commission_percent,2) <> p_commission_percent) then
    raise exception 'INVALID_COMMISSION_PERCENT';
  end if;
  if p_id is null then
    insert into public.delivery_companies(name,commission_percent)
      values(btrim(p_name),p_commission_percent) returning id into v_id;
  else
    update public.delivery_companies set name=btrim(p_name),commission_percent=p_commission_percent
     where id=p_id returning id into v_id;
    if not found then raise exception 'COMPANY_NOT_FOUND'; end if;
  end if;
  return v_id;
end;
$$;
create function public.set_driver_delivery_company(p_driver_id uuid, p_company_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_at timestamptz;
begin
  perform private.require_delivery_admin();
  perform 1 from public.drivers where id=p_driver_id for update;
  if not found then raise exception 'DRIVER_NOT_FOUND'; end if;
  v_at := clock_timestamp();
  if private.driver_company_at(p_driver_id,v_at) is distinct from p_company_id then
    insert into public.driver_company_history(driver_id,effective_at,company_id)
      values(p_driver_id,v_at,p_company_id);
  end if;
end;
$$;
revoke all on function public.save_delivery_company(text,numeric,uuid), public.set_driver_delivery_company(uuid,uuid)
  from public, anon, authenticated;
grant execute on function public.save_delivery_company(text,numeric,uuid), public.set_driver_delivery_company(uuid,uuid)
  to authenticated;

-- Keep only a running distance and the previous fix. Discard the previous
-- coordinate on reassignment/termination, including a cancelled trip.
create table private.delivery_trip_meter (
  order_id uuid primary key references public.orders(id) on delete cascade,
  driver_id uuid not null references public.drivers(id) on delete cascade,
  first_at timestamptz not null,
  last_at timestamptz not null,
  last_geo geography(Point,4326) not null,
  meters double precision not null default 0,
  samples integer not null default 1,
  continuous boolean not null default true,
  start_near_pickup boolean
);
alter table private.delivery_trip_meter enable row level security;
revoke all on private.delivery_trip_meter from public,anon,authenticated;

-- A separate RPC keeps installed driver clients' existing driver_ping contract.
-- The order row coordinates concurrent fixes with a reassignment or completion.
create function public.record_delivery_fix(p_order_id uuid,p_at timestamptz,
  p_lat double precision,p_lng double precision,p_accuracy_m double precision)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_order public.orders;
  v_previous private.delivery_trip_meter;
  v_point geography(Point,4326);
  v_length double precision;
  v_seconds double precision;
begin
  if p_at is null or p_at < clock_timestamp()-interval '2 minutes' or p_at > clock_timestamp()+interval '5 seconds'
     or p_accuracy_m is null or p_accuracy_m not between 0 and 65
     or p_lat is null or p_lat not between -90 and 90 or p_lng is null or p_lng not between -180 and 180 then return; end if;
  select o.* into v_order from public.orders o join public.drivers d on d.id=o.assigned_driver_id
    where o.id=p_order_id and d.profile_id=auth.uid() and o.status in ('picked_up','out_for_delivery')
      and o.picked_up_at <= p_at for update of o;
  if not found then return; end if;
  v_point := st_setsrid(st_makepoint(p_lng,p_lat),4326)::geography;
  select * into v_previous from private.delivery_trip_meter where order_id=p_order_id;
  if not found then
    insert into private.delivery_trip_meter(order_id,driver_id,first_at,last_at,last_geo,start_near_pickup)
      select p_order_id,v_order.assigned_driver_id,p_at,p_at,v_point,st_dwithin(r.geo,v_point,150)
        from public.restaurants r where r.id=v_order.restaurant_id;
    return;
  end if;
  if p_at <= v_previous.last_at then return; end if; -- duplicate or delayed OS batch
  v_seconds := extract(epoch from p_at-v_previous.last_at);
  v_length := st_distance(v_previous.last_geo,v_point);
  update private.delivery_trip_meter
     set last_at=p_at,last_geo=v_point,meters=meters+v_length,samples=samples+1,
         continuous=continuous and v_seconds <= 120 and v_length/v_seconds <= 60
   where order_id=p_order_id;
end;
$$;
revoke all on function public.record_delivery_fix(uuid,timestamptz,double precision,double precision,double precision)
  from public,anon,authenticated;
grant execute on function public.record_delivery_fix(uuid,timestamptz,double precision,double precision,double precision)
  to authenticated;

create table private.delivery_order_outcomes (
  order_id uuid primary key references public.orders(id) on delete cascade,
  driver_id uuid,
  company_id uuid references public.delivery_companies(id) on delete restrict,
  terminal_status text not null check (terminal_status in ('delivered','cancelled','rejected')),
  occurred_at timestamptz,
  distance_km double precision,
  distance_source text not null check (distance_source in ('gps','estimated','unavailable'))
);
create index delivery_outcomes_time on private.delivery_order_outcomes(occurred_at);
create index if not exists orders_operations_placed_at on public.orders(placed_at);
alter table private.delivery_order_outcomes enable row level security;
revoke all on private.delivery_order_outcomes from public,anon,authenticated;

-- Legacy mobile history stores Unix milliseconds. Only convert a value with
-- that exact shape; malformed or absent evidence stays undated.
create function private.legacy_delivery_terminal_time(p_history jsonb,p_status text)
returns timestamptz language sql immutable as $$
  select min(to_timestamp((j->>'at')::bigint/1000.0))
  from jsonb_array_elements(case when jsonb_typeof(p_history)='array' then p_history else '[]'::jsonb end) j
  where j->>'status'=p_status and j->>'at' ~ '^[0-9]{13}$';
$$;
revoke all on function private.legacy_delivery_terminal_time(jsonb,text) from public,anon,authenticated;

create function private.capture_delivery_outcome() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_meter private.delivery_trip_meter;
  v_time timestamptz;
  v_km double precision;
  v_source text := 'unavailable';
begin
  if tg_op = 'UPDATE' and old.assigned_driver_id is distinct from new.assigned_driver_id then
    delete from private.delivery_trip_meter where order_id=new.id;
  end if;
  if new.status not in ('delivered','cancelled','rejected') or
     (tg_op = 'UPDATE' and old.status=new.status) then return null; end if;
  v_time := coalesce(case when new.status='delivered' then new.delivered_at end,
       case when tg_op='UPDATE' then now() else private.legacy_delivery_terminal_time(new.history,new.status::text) end);
  if new.status='delivered' then
    select * into v_meter from private.delivery_trip_meter where order_id=new.id;
    if v_meter.driver_id = new.assigned_driver_id and v_meter.continuous and v_meter.samples >= 2
       and v_meter.first_at between new.picked_up_at and new.picked_up_at + interval '90 seconds'
       and v_meter.last_at between v_time - interval '90 seconds' and v_time + interval '5 seconds'
       and v_meter.start_near_pickup is distinct from false
       and (new.dropoff_geo is null or st_dwithin(v_meter.last_geo,new.dropoff_geo,150))
       and ((v_meter.start_near_pickup and new.dropoff_geo is not null)
            or v_meter.last_at-v_meter.first_at >= (v_time-new.picked_up_at)*0.8) then
      v_km := v_meter.meters/1000;
      v_source := 'gps';
    else
      select st_distance(r.geo,new.dropoff_geo)/1000 into v_km from public.restaurants r where r.id=new.restaurant_id;
      if v_km is not null then v_source := 'estimated'; end if;
    end if;
  end if;
  insert into private.delivery_order_outcomes(order_id,driver_id,company_id,terminal_status,occurred_at,distance_km,distance_source)
    values(new.id,new.assigned_driver_id,private.driver_company_at(new.assigned_driver_id,v_time),new.status::text,v_time,v_km,v_source)
    on conflict (order_id) do nothing;
  delete from private.delivery_trip_meter where order_id=new.id;
  return null;
end;
$$;
revoke all on function private.capture_delivery_outcome() from public,anon,authenticated;
create trigger capture_delivery_outcome after insert or update of status,assigned_driver_id on public.orders
 for each row execute function private.capture_delivery_outcome();

-- Older installs kept the last coordinate only. Estimates use available
-- endpoints and are frozen here. Never substitute mutable updated_at for
-- a missing historical terminal time or backdate a new membership.
insert into private.delivery_order_outcomes(order_id,driver_id,terminal_status,occurred_at,distance_km,distance_source)
select o.id,coalesce(o.assigned_driver_id,case when o.status='delivered' then e.driver_id end),o.status::text,
       coalesce(case when o.status='delivered' then o.delivered_at end,event.at,private.legacy_delivery_terminal_time(o.history,o.status::text)),
       case when o.status='delivered' then st_distance(r.geo,o.dropoff_geo)/1000 end,
       case when o.status='delivered' and r.geo is not null and o.dropoff_geo is not null then 'estimated' else 'unavailable' end
  from public.orders o
  join public.restaurants r on r.id=o.restaurant_id
  left join public.driver_earnings e on e.order_id=o.id
  left join lateral (select min(se.created_at) as at from public.order_status_events se
                      where se.order_id=o.id and se.status=o.status) event on true
 where o.status in ('delivered','cancelled','rejected') on conflict(order_id) do nothing;

-- Imports can insert the terminal order before its audit event. Complete the
-- missing date exactly once when that evidence arrives.
create function private.date_delivery_outcome_from_event() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  update private.delivery_order_outcomes t set occurred_at=new.created_at,
     company_id=private.driver_company_at(t.driver_id,new.created_at)
   where t.order_id=new.order_id and t.terminal_status=new.status::text and t.occurred_at is null;
  return null;
end;
$$;
revoke all on function private.date_delivery_outcome_from_event() from public,anon,authenticated;
create trigger date_delivery_outcome_from_event after insert on public.order_status_events
 for each row when (new.status in ('delivered','cancelled','rejected')) execute function private.date_delivery_outcome_from_event();

create function private.require_delivery_report(p_start timestamptz,p_end timestamptz) returns void
language plpgsql stable set search_path=public,pg_temp as $$
begin
  if coalesce(public.auth_role()::text,'') not in ('admin','dispatcher') then raise exception 'NOT_AUTHORIZED'; end if;
  if public.auth_role()::text='admin' then perform private.require_delivery_admin(); end if;
  if not coalesce(public.ops_can('dispatch_orders') or public.ops_can('view_analytics'),false) then raise exception 'NOT_AUTHORIZED'; end if;
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end)
     or p_end <= p_start or p_end-p_start > interval '367 days' then raise exception 'INVALID_REPORT_PERIOD'; end if;
end;
$$;
revoke all on function private.require_delivery_report(timestamptz,timestamptz) from public,anon,authenticated;

-- Derive rows only for orders with a placement or terminal event in the interval.
-- An open order belongs to its current assignee; terminal ownership is immutable.
create function private.delivery_report_orders(p_start timestamptz,p_end timestamptz)
returns table(order_id uuid,order_reference text,placed_at timestamptz,completed_at timestamptz,
 cancelled_at timestamptz,driver_id uuid,company_id uuid,distance_km double precision,distance_source text,undated_terminal boolean)
language sql stable set search_path=public,pg_temp as $$
  with ids as (
    select id from public.orders where placed_at >= p_start and placed_at < p_end
    union
    select order_id from private.delivery_order_outcomes where occurred_at >= p_start and occurred_at < p_end
  )
  select o.id,o.short_code,o.placed_at,
    case when t.terminal_status='delivered' then t.occurred_at end,
    case when t.terminal_status='cancelled' then t.occurred_at end,
    case when t.order_id is null then o.assigned_driver_id else t.driver_id end,
    case when t.order_id is null then private.driver_company_at(o.assigned_driver_id,now()) else t.company_id end,
    t.distance_km,t.distance_source,t.terminal_status in ('delivered','cancelled') and t.occurred_at is null
  from ids i join public.orders o on o.id=i.id left join private.delivery_order_outcomes t on t.order_id=i.id;
$$;
revoke all on function private.delivery_report_orders(timestamptz,timestamptz) from public,anon,authenticated;

create function private.delivery_filter(p_filter uuid,p_value uuid) returns boolean
language sql immutable as $$
  select p_filter is null or p_filter=coalesce(p_value,'00000000-0000-0000-0000-000000000000'::uuid);
$$;
revoke all on function private.delivery_filter(uuid,uuid) from public,anon,authenticated;

create function private.cairo_delivery_bucket(p_grain text,p_at timestamptz) returns timestamptz
language sql stable as $$
  select case when p_grain='hour' then date_trunc('hour',p_at,'UTC')
    else date_trunc(p_grain,p_at,'Africa/Cairo') end;
$$;
revoke all on function private.cairo_delivery_bucket(text,timestamptz) from public,anon,authenticated;

create function public.delivery_operations_deliveries(p_start timestamptz,p_end timestamptz,
  p_company_id uuid default null,p_driver_id uuid default null,p_limit integer default 100,p_offset integer default 0)
returns table(order_id uuid,order_reference text,delivered_at timestamptz,driver_id uuid,driver_name text,
 company_id uuid,company_name text,distance_km double precision,distance_source text)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  perform private.require_delivery_report(p_start,p_end);
  if p_limit is null or p_limit not between 1 and 500 or p_offset is null or p_offset < 0 then raise exception 'INVALID_PAGE'; end if;
  return query select o.id,o.short_code,t.occurred_at,t.driver_id,d.name,t.company_id,c.name,t.distance_km,t.distance_source
  from private.delivery_order_outcomes t join public.orders o on o.id=t.order_id
  left join public.drivers d on d.id=t.driver_id left join public.delivery_companies c on c.id=t.company_id
  where t.terminal_status='delivered' and t.occurred_at >= p_start and t.occurred_at < p_end
    and private.delivery_filter(p_company_id,t.company_id) and private.delivery_filter(p_driver_id,t.driver_id)
  order by t.occurred_at desc,o.id limit p_limit offset p_offset;
end;
$$;

create function public.delivery_operations_report(p_start timestamptz,p_end timestamptz,p_grain text,
  p_company_id uuid default null,p_driver_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_result jsonb;
begin
  perform private.require_delivery_report(p_start,p_end);
  if p_grain is null or p_grain not in ('hour','day','week','month') then raise exception 'INVALID_REPORT_GRAIN'; end if;
  with
  all_companies as (
    select id,name,commission_percent from public.delivery_companies
    union all select null::uuid,'Unassigned',null::numeric
  ),
  roster as materialized (
    select d.id,d.name,d.status,d.is_active,private.driver_company_at(d.id,now()) as company_id,
           d.last_ping_at, st_y(d.current_geo::geometry) as latitude, st_x(d.current_geo::geometry) as longitude,
           (d.current_geo is null or d.last_ping_at is null or d.last_ping_at <= now() - make_interval(secs =>
             coalesce((select (value #>> '{}')::int from public.platform_settings where key='dispatch_max_ping_age_seconds'),300))) as stale
      from public.drivers d
  ),
  current_orders as (
    select o.assigned_driver_id driver_id,o.id order_id,o.short_code order_reference,o.status,
           a.status as assignment_status,o.placed_at,
           coalesce(a.status='accepted',o.status in ('picked_up','out_for_delivery')) as on_job
      from public.orders o left join public.order_assignments a on a.order_id=o.id and a.driver_id=o.assigned_driver_id
        and a.status in ('offered','accepted')
     where o.assigned_driver_id is not null and o.status not in ('delivered','cancelled','rejected')
       and (a.status is distinct from 'offered' or a.offer_expires_at is null or a.offer_expires_at>now())
  ),
  live as materialized (
    select r.*,c.name company_name,coalesce(jobs.on_job,false) on_job,jobs.assignments,
      jobs.assignments->0->>'order_id' order_id,jobs.assignments->0->>'order_reference' order_reference
    from roster r join all_companies c on c.id is not distinct from r.company_id
    left join lateral (
      select bool_or(j.on_job) on_job,jsonb_agg(jsonb_build_object('order_id',j.order_id,'order_reference',j.order_reference,
        'status',j.status,'assignment_status',j.assignment_status) order by j.on_job desc,j.placed_at,j.order_id) assignments
      from current_orders j where j.driver_id=r.id
    ) jobs on true
    where private.delivery_filter(p_company_id,r.company_id) and private.delivery_filter(p_driver_id,r.id)
  ),
  fleet_orders as materialized (select * from private.delivery_report_orders(p_start,p_end)),
  selected as materialized (
    select *,placed_at>=p_start and placed_at<p_end as was_placed,
        completed_at>=p_start and completed_at<p_end as was_completed,
        cancelled_at>=p_start and cancelled_at<p_end as was_cancelled
    from fleet_orders where private.delivery_filter(p_company_id,company_id) and private.delivery_filter(p_driver_id,driver_id)
  ),
  totals as materialized (
    select company_id,driver_id,grouping(driver_id) as company_level,
      count(*) filter(where was_placed) as placed,count(*) filter(where was_completed) as completed,
      count(*) filter(where was_cancelled) as cancelled,
      count(*) filter(where was_placed and completed_at<p_end) as completed_cohort,
      count(distinct driver_id) filter(where was_completed) as active_drivers,
      coalesce(sum(distance_km) filter(where was_completed and distance_source='gps'),0) as gps_km,
      coalesce(sum(distance_km) filter(where was_completed and distance_source='estimated'),0) as estimated_km,
      count(*) filter(where was_completed and distance_source='unavailable') as missing_distance
    from selected group by grouping sets ((company_id),(company_id,driver_id))
  ),
  roster_totals as (
    select company_id,count(*) registered,count(*) filter(where is_active and status in ('online','on_job') and not stale) online,
       count(*) filter(where on_job) on_job from live group by company_id
  ),
  companies as (
    select c.id company_id,c.name company_name,case when (select public.auth_role())='admin' then c.commission_percent end commission_percent,
       coalesce(r.registered,0) registered,coalesce(r.online,0) online,coalesce(r.on_job,0) on_job,
       coalesce(t.active_drivers,0) active_drivers,coalesce(t.placed,0) placed,coalesce(t.completed,0) completed,
       coalesce(t.cancelled,0) cancelled,coalesce(t.completed_cohort,0) completed_cohort,coalesce(t.placed,0) placed_cohort,
       (select count(*) from fleet_orders where completed_at>=p_start and completed_at<p_end) all_completed,
       coalesce(t.gps_km,0) gps_km,coalesce(t.estimated_km,0) estimated_km,coalesce(t.missing_distance,0) missing_distance
    from all_companies c left join roster_totals r on r.company_id is not distinct from c.id
    left join totals t on t.company_level=1 and t.company_id is not distinct from c.id
    where private.delivery_filter(p_company_id,c.id) and (p_driver_id is null or r.registered is not null or t.placed is not null)
  ),
  driver_keys as (select company_id,id driver_id from live union select company_id,driver_id from totals where company_level=0),
  driver_totals as (
    select k.driver_id,d.name driver_name,k.company_id,c.name company_name,
      coalesce(t.placed,0) placed,coalesce(t.completed,0) completed,coalesce(t.cancelled,0) cancelled,
      coalesce(t.gps_km,0) gps_km,coalesce(t.estimated_km,0) estimated_km,coalesce(t.missing_distance,0) missing_distance
    from driver_keys k left join public.drivers d on d.id=k.driver_id join all_companies c on c.id is not distinct from k.company_id
    left join totals t on t.company_level=0 and t.company_id is not distinct from k.company_id and t.driver_id is not distinct from k.driver_id
  ),
  event_counts as (
    select private.cairo_delivery_bucket(p_grain,e.at) b,
      count(*) filter(where e.kind='placed') placed,count(*) filter(where e.kind='completed') completed,
      count(*) filter(where e.kind='cancelled') cancelled
    from selected s cross join lateral (values(s.placed_at,'placed'),(s.completed_at,'completed'),(s.cancelled_at,'cancelled')) e(at,kind)
    where e.at>=p_start and e.at<p_end group by 1
  ),
  bucket_starts as (
    -- Iterate real hours, then truncate in Cairo. This preserves both real
    -- occurrences of a repeated local hour and skips a nonexistent spring hour.
    select distinct private.cairo_delivery_bucket(p_grain,h) b
    from generate_series(date_trunc('hour',p_start,'UTC'),p_end-interval '1 microsecond',interval '1 hour') h
  ),
  buckets as (select b.b bucket_start,coalesce(e.placed,0) placed,coalesce(e.completed,0) completed,
    coalesce(e.cancelled,0) cancelled from bucket_starts b left join event_counts e using(b))
  select jsonb_build_object(
    'undated_terminal_orders',(select count(*) from selected where was_placed and undated_terminal),
    'company_options',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'commission_percent',case when (select public.auth_role())='admin' then commission_percent end) order by name,id) from public.delivery_companies),'[]'::jsonb),
    'driver_options',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'company_id',company_id) order by name,id) from roster),'[]'::jsonb),
    'drivers',coalesce((select jsonb_agg(to_jsonb(l) order by name,id) from live l),'[]'::jsonb),
    'companies',coalesce((select jsonb_agg(to_jsonb(c) order by company_name,company_id) from companies c),'[]'::jsonb),
    'driver_totals',coalesce((select jsonb_agg(to_jsonb(d) order by driver_name,driver_id,company_id) from driver_totals d),'[]'::jsonb),
    'buckets',coalesce((select jsonb_agg(to_jsonb(b) order by bucket_start) from buckets b),'[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;
revoke all on function public.delivery_operations_report(timestamptz,timestamptz,text,uuid,uuid),
 public.delivery_operations_deliveries(timestamptz,timestamptz,uuid,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.delivery_operations_report(timestamptz,timestamptz,text,uuid,uuid),
 public.delivery_operations_deliveries(timestamptz,timestamptz,uuid,uuid,integer,integer) to authenticated;
