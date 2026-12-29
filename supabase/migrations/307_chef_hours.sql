-- Cairo wall-clock minutes, Sunday = 0. A date override replaces the
-- entire local day. Split overnight shifts at midnight. Missing = closed.
create table private.kitchen_chef_hours (
  provider_id uuid primary key references private.kitchen_providers(id) on delete cascade,
  weekly jsonb not null check (jsonb_array_length(weekly) = 7),
  overrides jsonb not null check (jsonb_array_length(overrides) <= 366),
  revision integer not null default 1 check (revision > 0)
);
alter table private.kitchen_chef_hours enable row level security;
revoke all on private.kitchen_chef_hours from public, anon, authenticated, service_role;

-- Also used on save. Adjacent windows form a continuous shift. Overlapping
-- windows are invalid, and an empty list is a valid closed day.
create function private.kitchen_chef_windows(p_windows jsonb) returns int4multirange
language plpgsql immutable set search_path = '' as $$
declare
  slot jsonb;
  span int4range;
  covered int4multirange := '{}';
begin
  if jsonb_typeof(p_windows) is distinct from 'array' then raise exception 'INVALID_CHEF_HOURS'; end if;
  if jsonb_array_length(p_windows) > 8 then raise exception 'INVALID_CHEF_HOURS'; end if;
  for slot in select value from jsonb_array_elements(p_windows) loop
    if jsonb_typeof(slot->'start') is distinct from 'number'
       or jsonb_typeof(slot->'end') is distinct from 'number'
       or slot - 'start' - 'end' <> '{}'
       or slot->>'start' !~ '^[0-9]{1,4}$' or slot->>'end' !~ '^[0-9]{1,4}$'
    then raise exception 'INVALID_CHEF_HOURS'; end if;
    if (slot->>'start')::integer >= (slot->>'end')::integer or (slot->>'end')::integer > 1440
    then raise exception 'INVALID_CHEF_HOURS'; end if;
    span := int4range((slot->>'start')::integer, (slot->>'end')::integer);
    if covered && span then raise exception 'INVALID_CHEF_HOURS'; end if;
    covered := covered + int4multirange(span);
  end loop;
  return covered;
end;
$$;

create function public.kitchen_chef_hours() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
  select jsonb_build_object('weekly',coalesce(h.weekly,'[[],[],[],[],[],[],[]]'),
    'overrides',coalesce(h.overrides,'[]'),'revision',coalesce(h.revision,0))
    into result from private.kitchen_providers p
    left join private.kitchen_chef_hours h on h.provider_id = p.id
    where p.owner_id = auth.uid() and p.status = 'approved' and p.offers_chef
      and private.kitchen_account_enabled(p.owner_id);
  if not found then raise exception 'CHEF_UNAVAILABLE'; end if;
  return result;
end;
$$;

create function public.kitchen_save_chef_hours(p_weekly jsonb, p_overrides jsonb, p_revision integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  provider uuid;
  previous private.kitchen_chef_hours;
  exception_day jsonb;
begin
  -- Same provider lock as request (share), quote and accept (update).
  -- A schedule edit never rewrites a booking or releases confirmed time.
  select p.id into provider from private.kitchen_providers p
    where p.owner_id = auth.uid() and p.status = 'approved' and p.offers_chef
      and private.kitchen_account_enabled(p.owner_id) for update;
  if not found then raise exception 'CHEF_UNAVAILABLE'; end if;
  if jsonb_typeof(p_weekly) is distinct from 'array' or jsonb_typeof(p_overrides) is distinct from 'array'
     or p_revision is null or p_revision < 0 then raise exception 'INVALID_CHEF_HOURS'; end if;
  if jsonb_array_length(p_weekly) <> 7 or jsonb_array_length(p_overrides) > 366
    then raise exception 'INVALID_CHEF_HOURS'; end if;
  perform private.kitchen_chef_windows(value) from jsonb_array_elements(p_weekly);
  for exception_day in select value from jsonb_array_elements(p_overrides) loop
    if jsonb_typeof(exception_day->'date') is distinct from 'string'
       or exception_day->>'date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or exception_day - 'date' - 'windows' <> '{}'
    then raise exception 'INVALID_CHEF_HOURS'; end if;
    perform (exception_day->>'date')::date;
    perform private.kitchen_chef_windows(exception_day->'windows');
  end loop;
  if exists (select from jsonb_array_elements(p_overrides) d group by d->>'date' having count(*) > 1)
    then raise exception 'INVALID_CHEF_HOURS'; end if;

  select * into previous from private.kitchen_chef_hours where provider_id = provider;
  -- A retried save after a lost response is harmless. Different stale edits
  -- cannot overwrite another device's schedule.
  if previous.weekly = p_weekly and previous.overrides = p_overrides then
    return public.kitchen_chef_hours();
  end if;
  if coalesce(previous.revision,0) <> p_revision then raise exception 'CHEF_HOURS_CHANGED'; end if;
  insert into private.kitchen_chef_hours as h(provider_id, weekly, overrides)
    values (provider, p_weekly, p_overrides)
    on conflict(provider_id) do update set weekly=excluded.weekly, overrides=excluded.overrides,
      revision=h.revision + 1;
  return public.kitchen_chef_hours();
exception when invalid_datetime_format or datetime_field_overflow then
  raise exception 'INVALID_CHEF_HOURS';
end;
$$;

-- The lookup, request, quote and acceptance paths all call this one predicate.
-- Check every minute touched by the half-open *elapsed* visit in Cairo time.
-- This skips nonexistent minutes at spring-forward and checks both occurrences
-- of a repeated hour in autumn, even for starts with fractional seconds.
create or replace function private.kitchen_chef_available(p_provider uuid, p_start timestamptz, p_hours integer)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  schedule private.kitchen_chef_hours;
  finish timestamptz;
  visit record;
  windows jsonb;
begin
  if p_start is null or not isfinite(p_start) or p_hours is null or p_hours not between 1 and 24
    then return false; end if;
  select * into schedule from private.kitchen_chef_hours where provider_id = p_provider;
  if not found then return false; end if;
  finish := p_start + make_interval(hours => p_hours);
  if exists (select from private.kitchen_bookings b where b.provider_id = p_provider
      and b.kind = 'chef' and b.status = 'confirmed' and b.service_at < finish
      and p_start < b.service_at + make_interval(hours => b.hours)) then return false; end if;
  for visit in
    select local_at::date as day, range_agg(int4range(minute_of_day, minute_of_day+1)) as minutes
    from (
      select local_at, extract(hour from local_at)::int * 60 + extract(minute from local_at)::int as minute_of_day
      from (
        select t at time zone 'Africa/Cairo' as local_at
        from generate_series(date_trunc('minute',p_start,'UTC'), finish - interval '1 microsecond',
          interval '1 minute') t
      ) local_times
    ) touched group by local_at::date
  loop
    select d->'windows' into windows from jsonb_array_elements(schedule.overrides) d
      where d->>'date' = to_char(visit.day,'YYYY-MM-DD');
    if not found then windows := schedule.weekly->(extract(dow from visit.day)::int); end if;
    if not (visit.minutes <@ private.kitchen_chef_windows(windows)) then return false; end if;
  end loop;
  return true;
exception when datetime_field_overflow then return false;
end;
$$;

revoke all on function private.kitchen_chef_windows(jsonb),
  private.kitchen_chef_available(uuid,timestamptz,integer),
  public.kitchen_chef_hours(), public.kitchen_save_chef_hours(jsonb,jsonb,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.kitchen_chef_hours(), public.kitchen_save_chef_hours(jsonb,jsonb,integer)
  to authenticated;
