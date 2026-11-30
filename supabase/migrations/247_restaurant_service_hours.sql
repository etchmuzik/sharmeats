-- A missing calendar preserves the existing manual open flag. Explicit weekly
-- windows are in Cairo wall time. A pause is an instant and needs no reset job.
create table private.restaurant_service_settings (
 restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
 weekly_hours jsonb,
 paused_until timestamptz,
 revision integer not null check(revision>0),
 updated_at timestamptz not null default clock_timestamp(),
 updated_by uuid references public.users(id) on delete set null
);
alter table private.restaurant_service_settings enable row level security;
revoke all on private.restaurant_service_settings from public,anon,authenticated;

create function private.service_windows(hours jsonb)
returns table(weekday integer,start_min integer,end_min integer)
language sql immutable parallel safe set search_path='' as $$
 select (entry->>'weekday')::int,
  split_part(entry->>'opens_at',':',1)::int*60+split_part(entry->>'opens_at',':',2)::int,
  split_part(entry->>'closes_at',':',1)::int*60+split_part(entry->>'closes_at',':',2)::int
 from jsonb_array_elements(hours) entry;
$$;

create function private.canonical_service_hours(hours jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare canonical jsonb;
begin
 if hours is null or hours='null'::jsonb then return null; end if;
 if jsonb_typeof(hours)<>'array' or pg_column_size(hours)>32768 then raise exception 'INVALID_SERVICE_HOURS' using errcode='23514'; end if;
 if jsonb_array_length(hours)>56 then raise exception 'INVALID_SERVICE_HOURS' using errcode='23514'; end if;
 if exists(select from jsonb_array_elements(hours) x where jsonb_typeof(x)<>'object'
   or not(x ?& array['weekday','opens_at','closes_at']) or (x-'weekday'-'opens_at'-'closes_at')<>'{}'
   or jsonb_typeof(x->'weekday')<>'number' or coalesce(x->>'weekday','')!~'^[0-6]$'
   or coalesce(x->>'opens_at','')!~'^([01][0-9]|2[0-3]):[0-5][0-9]$'
   or coalesce(x->>'closes_at','')!~'^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'
   or x->>'opens_at'=x->>'closes_at') then raise exception 'INVALID_SERVICE_HOURS' using errcode='23514'; end if;
 -- Compare shifts on both sides of the Saturday/Sunday seam. Adjacent half-open shifts are valid.
 if exists(with spans as (select row_number() over () as n, weekday*1440+start_min as lo,
    weekday*1440+end_min+case when end_min<start_min then 1440 else 0 end as hi from private.service_windows(hours))
    select from spans a join spans b on a.n<b.n cross join (values(-10080),(0),(10080)) shift(delta)
    where a.lo<b.hi+delta and b.lo+delta<a.hi) then raise exception 'OVERLAPPING_SERVICE_HOURS' using errcode='23514'; end if;
 select coalesce(jsonb_agg(x order by (x->>'weekday')::int,x->>'opens_at'), '[]') into canonical from jsonb_array_elements(hours) x;
 return canonical;
end $$;

create function private.weekly_service_open(hours jsonb,at_time timestamptz) returns boolean
language sql stable parallel safe set search_path='' as $$
 select hours is null or exists(
   select from (select extract(dow from local_time)::int*1440+extract(hour from local_time)::int*60+
                extract(minute from local_time)::int as minute from (select at_time at time zone 'Africa/Cairo' as local_time) z) t
   cross join private.service_windows(hours) w cross join (values(0),(10080)) off(delta)
   where t.minute+delta >= w.weekday*1440+w.start_min and t.minute+delta <
      w.weekday*1440+w.end_min+case when w.end_min<w.start_min then 1440 else 0 end);
$$;

create function private.service_open_reason(manually_open boolean,hours jsonb,pause_until timestamptz,at_time timestamptz) returns text
language sql stable parallel safe set search_path='' as $$
 select case when not manually_open then 'manual_closed' when at_time<pause_until then 'paused'
   when private.weekly_service_open(hours,at_time) then 'open' else 'outside_hours' end;
$$;

create function private.next_service_open(hours jsonb,from_time timestamptz) returns timestamptz
language plpgsql stable set search_path='' as $$
declare candidate timestamptz; candidates timestamptz[];
begin
 if private.weekly_service_open(hours,from_time) then return from_time; end if;
 if hours='[]'::jsonb then return null; end if;
 -- Cairo changes its clock at midnight. Include the transition itself as
 -- well as both real occurrences of a repeated opening time. Checking each
 -- instant in Cairo also drops openings entirely inside a skipped hour.
 with days as (select (from_time at time zone 'Africa/Cairo')::date+i as day from generate_series(0,8) i),
 boundaries as (
   select d.day::timestamp+make_interval(mins=>w.start_min) as wall_time from days d join private.service_windows(hours) w
     on w.weekday=extract(dow from d.day)::int
   union select day::timestamp from days
 ), instants as (select (wall_time at time zone 'Africa/Cairo')+make_interval(hours=>k) as instant
   from boundaries cross join generate_series(-1,1) k)
 select array_agg(distinct instant order by instant) into candidates from instants where instant>=from_time;
 -- Stop at the first valid boundary. Checking every candidate repeatedly
 -- decodes every shift even after the next opening has already been found.
 foreach candidate in array coalesce(candidates,'{}'::timestamptz[]) loop
   if private.weekly_service_open(hours,candidate) then return candidate; end if;
 end loop;
 return null;
end $$;

create function private.service_availability(venue uuid,manually_open boolean,hours jsonb,pause_until timestamptz,at_time timestamptz)
returns table(restaurant_id uuid,is_open boolean,reason text,next_open_at timestamptz,evaluated_at timestamptz,timezone text,schedule_configured boolean,paused_until timestamptz)
language sql stable set search_path='' as $$
 with evaluated as materialized (select private.service_open_reason(manually_open,hours,pause_until,at_time) as state)
 select venue,state='open',state,
   case when state in ('paused','outside_hours') then private.next_service_open(hours,greatest(at_time,pause_until)) end,
   at_time,'Africa/Cairo'::text,hours is not null,case when pause_until>at_time then pause_until end
 from evaluated;
$$;

create function public.get_restaurant_availability(p_restaurant_ids uuid[],p_at timestamptz default null)
returns table(restaurant_id uuid,is_open boolean,reason text,next_open_at timestamptz,evaluated_at timestamptz,timezone text,schedule_configured boolean,paused_until timestamptz)
language plpgsql stable security definer set search_path='' as $$
declare target timestamptz:=coalesce(p_at,statement_timestamp());
begin
 if cardinality(p_restaurant_ids)>100 or not isfinite(target) then raise exception 'INVALID_AVAILABILITY_QUERY' using errcode='23514'; end if;
 return query select a.* from public.restaurants r left join private.restaurant_service_settings s on s.restaurant_id=r.id
 cross join lateral private.service_availability(r.id,r.is_open,s.weekly_hours,s.paused_until,target) a
 where r.id=any(p_restaurant_ids) and r.is_active and public.user_can_view_vertical(auth.uid(),r.vertical_id);
end $$;

create function public.get_restaurant_availability_slots(p_restaurant_id uuid,p_times timestamptz[])
returns table(restaurant_id uuid,is_open boolean,reason text,next_open_at timestamptz,evaluated_at timestamptz,timezone text,schedule_configured boolean,paused_until timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
 if cardinality(p_times)>16 or exists(select from unnest(p_times) t where t is null or not isfinite(t))
 then raise exception 'INVALID_AVAILABILITY_QUERY' using errcode='23514'; end if;
 return query select a.* from public.restaurants r left join private.restaurant_service_settings s on s.restaurant_id=r.id
 cross join (select distinct unnest(p_times) as instant) dates
 cross join lateral private.service_availability(r.id,r.is_open,s.weekly_hours,s.paused_until,dates.instant) a
 where r.id=p_restaurant_id and r.is_active and public.user_can_view_vertical(auth.uid(),r.vertical_id)
 order by dates.instant;
end $$;

create function public.get_restaurant_service_settings(p_restaurant_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare settings private.restaurant_service_settings;
begin
 if not public.is_merchant_manager(p_restaurant_id) or not exists(select from public.users where id=auth.uid() and not is_blocked)
 then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 select * into settings from private.restaurant_service_settings where restaurant_id=p_restaurant_id;
 return jsonb_build_object('restaurant_id',p_restaurant_id,'timezone','Africa/Cairo','weekly_hours',settings.weekly_hours,
   'paused_until',case when settings.paused_until>statement_timestamp() then settings.paused_until end,'revision',coalesce(settings.revision,0));
end $$;

create function public.set_restaurant_service_settings(p_restaurant_id uuid,p_weekly_hours jsonb,p_paused_until timestamptz,p_expected_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare settings private.restaurant_service_settings; hours jsonb; pause_until timestamptz;
begin
 -- Lock the actual membership until commit. Removing a manager and saving
 -- service hours cannot both proceed on stale authority.
 perform 1 from public.merchant_staff m join public.users u on u.id=m.profile_id
  where m.restaurant_id=p_restaurant_id and m.profile_id=auth.uid() and m.staff_role in ('owner','manager') and not u.is_blocked for share of m,u;
 if not found then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 if p_expected_revision is null or p_expected_revision<0 or (p_paused_until is not null and not isfinite(p_paused_until)) then
   raise exception 'INVALID_SERVICE_SETTINGS' using errcode='23514'; end if;
 hours:=private.canonical_service_hours(p_weekly_hours);
 pause_until:=case when p_paused_until>clock_timestamp() then p_paused_until end;
 -- Same venue lock as place_order; support concurrent first saves and receipt replay.
 perform 1 from public.restaurants r where r.id=p_restaurant_id for update;
 select * into settings from private.restaurant_service_settings where restaurant_id=p_restaurant_id;
 if settings.weekly_hours is not distinct from hours and
    (case when settings.paused_until>clock_timestamp() then settings.paused_until end) is not distinct from pause_until then
   return public.get_restaurant_service_settings(p_restaurant_id);
 end if;
 if coalesce(settings.revision,0)<>p_expected_revision then raise exception 'SERVICE_SETTINGS_CHANGED' using errcode='23514'; end if;
 insert into private.restaurant_service_settings(restaurant_id,weekly_hours,paused_until,revision,updated_by)
 values(p_restaurant_id,hours,pause_until,coalesce(settings.revision,0)+1,auth.uid())
 on conflict(restaurant_id) do update set weekly_hours=excluded.weekly_hours,paused_until=excluded.paused_until,
   revision=excluded.revision,updated_by=excluded.updated_by,updated_at=clock_timestamp();
 return public.get_restaurant_service_settings(p_restaurant_id);
end $$;

-- The authoritative delegate has already recovered a committed idempotency
-- key and locked the selected venue before it tests the manual intake flag.
do $$
declare def text:=pg_get_functiondef('private.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[])'::regprocedure);
 anchor text:='if not v_rest.is_active or not v_rest.is_open then';
begin
 if strpos(def,anchor)=0 then raise exception 'Unknown checkout availability authority'; end if;
 execute replace(def,anchor,'if not v_rest.is_active or not v_rest.is_open or exists(
   select from private.restaurant_service_settings s where s.restaurant_id=v_rest.id
     and (s.weekly_hours is not null or s.paused_until>clock_timestamp())
     and (not isfinite(p_scheduled_for) or p_scheduled_for<=clock_timestamp() or
       private.service_open_reason(true,s.weekly_hours,s.paused_until,coalesce(p_scheduled_for,clock_timestamp()))<>''open'')) then');
end $$;

revoke all on function private.service_windows(jsonb),private.canonical_service_hours(jsonb),private.weekly_service_open(jsonb,timestamptz),
 private.service_open_reason(boolean,jsonb,timestamptz,timestamptz),private.next_service_open(jsonb,timestamptz),
 private.service_availability(uuid,boolean,jsonb,timestamptz,timestamptz) from public,anon,authenticated;
revoke all on function public.get_restaurant_availability(uuid[],timestamptz),public.get_restaurant_availability_slots(uuid,timestamptz[]),
 public.get_restaurant_service_settings(uuid),public.set_restaurant_service_settings(uuid,jsonb,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.get_restaurant_availability(uuid[],timestamptz),public.get_restaurant_availability_slots(uuid,timestamptz[]) to anon,authenticated,service_role;
grant execute on function public.get_restaurant_service_settings(uuid),public.set_restaurant_service_settings(uuid,jsonb,timestamptz,integer) to authenticated;
notify pgrst,'reload schema';
