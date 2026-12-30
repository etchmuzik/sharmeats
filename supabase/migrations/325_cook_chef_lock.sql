-- No home cook or private chef goes live on a name and a short text.
--
-- Each service (meals, chef) is approved, and paused, on its own, and only once
-- an admin confirms what they saw: ID, a valid health certificate, how payment
-- is settled, and accepted terms. Papers are shown to the team, not stored here.
--
-- The apps keep reading offers_meals / offers_chef / status, so no app update is
-- needed: from now on offers_* say what is live, requested_* what was asked for.
-- The admin check comes from 322. Undo: scripts/rollback-325-cook-chef-lock.sql.
set local lock_timeout='3s';

alter table private.kitchen_providers
  add column requested_meals boolean not null default false,
  add column requested_chef boolean not null default false;
-- Nobody was approved with these checks, so anyone approved before is reviewed again.
update private.kitchen_providers set requested_meals=offers_meals, requested_chef=offers_chef,
  status=case when status='approved' then 'pending' else status end;

create table private.kitchen_service_reviews (
  provider_id uuid not null references private.kitchen_providers(id) on delete cascade,
  service text not null check (service in ('meals','chef')),
  health_valid_until date not null,
  approved_by uuid not null,
  approved_at timestamptz not null,
  paused_by uuid,
  paused_at timestamptz,
  pause_reason text check (length(pause_reason) between 6 and 300),
  primary key (provider_id, service),
  check ((paused_at is null)=(paused_by is null) and (paused_at is null)=(pause_reason is null))
);
alter table private.kitchen_service_reviews enable row level security;

-- What is live is exactly what is on offer. Someone with everything paused stays
-- approved with nothing on offer, because the app shows agreed bookings only then.
alter table private.kitchen_providers drop constraint kitchen_providers_check;
alter table private.kitchen_providers add constraint kitchen_providers_offer
  check (offers_meals or offers_chef or status='approved');
create function private.apply_kitchen_reviews(p_id uuid) returns void
language sql security definer set search_path = '' as $$
  update private.kitchen_providers p set status='approved',
    offers_meals=exists(select from private.kitchen_service_reviews r where r.provider_id=p_id and r.service='meals' and r.paused_at is null),
    offers_chef=exists(select from private.kitchen_service_reviews r where r.provider_id=p_id and r.service='chef' and r.paused_at is null)
  where p.id=p_id
$$;
revoke all on function private.apply_kitchen_reviews(uuid)
  from public, anon, authenticated;

-- Asked every time, so a certificate that ends stops new work by itself. It
-- still counts on its last day, in Cairo.
create function private.kitchen_service_live(p_id uuid, p_service text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from private.kitchen_providers p join private.kitchen_service_reviews r on r.provider_id=p.id
    where p.id=p_id and p.status='approved' and r.service=p_service and r.paused_at is null
      and r.health_valid_until >= (statement_timestamp() at time zone 'Africa/Cairo')::date)
$$;
revoke all on function private.kitchen_service_live(uuid,text) from public, anon, authenticated;

-- The app's catalog and the cook's own screen both read offers from here.
create or replace view private.kitchen_provider_cards as
select id, name, area, bio,
  offers_meals and (status<>'approved' or private.kitchen_service_live(id,'meals')) as offers_meals,
  offers_chef and (status<>'approved' or private.kitchen_service_live(id,'chef')) as offers_chef,
  status from private.kitchen_providers;

-- Customers see nobody without a live service, and no meals from an ended one.
do $migration$
declare
  source text := pg_get_functiondef('public.kitchen_catalog()'::regprocedure);
  people text := $old$using(id) where p.status = 'approved'$old$;
  meals text := $old$where p.status = 'approved' and p.offers_meals$old$;
begin
  if length(source)-length(replace(source,people,'')) <> length(people)
     or length(source)-length(replace(source,meals,'')) <> length(meals) then raise exception 'Unexpected kitchen_catalog'; end if;
  source := replace(source,people,people||' and (p.offers_meals or p.offers_chef)');
  execute replace(source,meals,meals||$new$ and private.kitchen_service_live(p.id,'meals')$new$);
end $migration$;

create function public.kitchen_admin_approve_service(p_id uuid, p_service text, p_checks jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  provider private.kitchen_providers;
  valid_until date;
begin
  perform private.require_admin_with_code();
  select * into provider from private.kitchen_providers where id=p_id for update;
  if not found or provider.owner_id is null or provider.status='rejected'
     or not private.kitchen_account_enabled(provider.owner_id) then
    raise exception 'NO_OPEN_APPLICATION' using errcode='23514';
  end if;
  if not coalesce(case p_service when 'meals' then provider.requested_meals when 'chef' then provider.requested_chef end,false) then
    raise exception 'SERVICE_NOT_REQUESTED' using errcode='23514';
  end if;
  if coalesce(p_checks,'{}') @> '{"identity":true,"health_certificate":true,"payment":true,"terms":true}' is not true then
    raise exception 'SERVICE_CHECKS_REQUIRED' using errcode='23514';
  end if;
  begin
    valid_until:=(p_checks->>'health_valid_until')::date;
  exception when invalid_datetime_format or datetime_field_overflow then valid_until:=null;
  end;
  if valid_until is null or not isfinite(valid_until)
     or valid_until <= (statement_timestamp() at time zone 'Africa/Cairo')::date then
    raise exception 'HEALTH_CERTIFICATE_EXPIRED' using errcode='23514';
  end if;
  insert into private.kitchen_service_reviews(provider_id,service,health_valid_until,approved_by,approved_at)
    values(p_id,p_service,valid_until,auth.uid(),statement_timestamp())
  on conflict (provider_id,service) do update set health_valid_until=excluded.health_valid_until,
    approved_by=excluded.approved_by, approved_at=excluded.approved_at,
    paused_by=null, paused_at=null, pause_reason=null;
  perform private.apply_kitchen_reviews(p_id);
  return p_id;
end $$;

create function public.kitchen_admin_pause_service(p_id uuid, p_service text, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  if coalesce(length(btrim(p_reason)),0) not between 6 and 300 then
    raise exception 'REASON_REQUIRED' using errcode='23514';
  end if;
  -- The same lock that requests, quotes and acceptances take.
  perform from private.kitchen_providers where id=p_id for update;
  update private.kitchen_service_reviews set paused_by=auth.uid(), paused_at=statement_timestamp(), pause_reason=btrim(p_reason)
    where provider_id=p_id and service=p_service and paused_at is null;
  if not found then raise exception 'SERVICE_NOT_LIVE' using errcode='23514'; end if;
  perform private.apply_kitchen_reviews(p_id);
  return p_id;
end $$;

-- The old one-press approval stays only to refuse. A page opened before this
-- release can't approve anyone either.
create or replace function public.kitchen_admin_review(p_id uuid, p_approve boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  if p_approve is null then raise exception 'DECISION_REQUIRED'; end if;
  if p_approve then raise exception 'SERVICE_CHECKS_REQUIRED' using errcode='23514'; end if;
  update private.kitchen_providers set status='rejected'
    where id = p_id and owner_id is not null and status in ('pending','rejected');
  if not found then raise exception 'NO_PENDING_APPLICATION'; end if;
  return p_id;
end $$;

-- Also lists live cooks and chefs, so each service can be paused or added later.
-- The sign-in phone is how the team asks to see the papers.
create or replace function public.kitchen_admin_applications() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  return (select coalesce(jsonb_agg(to_jsonb(card) || jsonb_build_object(
      'phone', (select u.phone from public.users u where u.id=p.owner_id),
      'blocked', not private.kitchen_account_enabled(p.owner_id),
      'services', (select jsonb_agg(jsonb_build_object('service',s.service,
          'state',case when r.provider_id is null then 'waiting' when r.paused_at is not null then 'paused' else 'live' end,
          'health_valid_until',r.health_valid_until,'pause_reason',r.pause_reason,
          'upcoming',(select count(*) from private.kitchen_bookings b where b.provider_id=p.id
            and b.kind=case s.service when 'meals' then 'meal' else 'chef' end
            and b.status='confirmed' and b.service_at>statement_timestamp())) order by s.service desc)
        from (values ('meals',p.requested_meals),('chef',p.requested_chef)) s(service,requested)
        left join private.kitchen_service_reviews r on r.provider_id=p.id and r.service=s.service
        where s.requested)) order by card.status desc, card.name, card.id), '[]'::jsonb)
    from private.kitchen_provider_cards card join private.kitchen_providers p using(id)
    where p.status in ('pending','approved') and p.owner_id is not null);
end $$;

-- The 224 body, keeping what was asked for apart from what is live.
create or replace function public.kitchen_apply(p_data jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_provider private.kitchen_providers;
  v_name text := btrim(p_data->>'name');
  v_area text := btrim(p_data->>'area');
  v_bio text := btrim(p_data->>'bio');
  v_meals boolean := (p_data->>'offers_meals')::boolean;
  v_chef boolean := (p_data->>'offers_chef')::boolean;
begin
  if not exists (select 1 from auth.users where id = v_owner and is_anonymous is false) then
    raise exception 'DURABLE_ACCOUNT_REQUIRED' using errcode = '42501';
  end if;
  if not private.kitchen_account_enabled(v_owner) then raise exception 'USER_BLOCKED'; end if;
  insert into private.kitchen_providers(owner_id,name,area,bio,offers_meals,offers_chef,requested_meals,requested_chef)
  values(v_owner,v_name,v_area,v_bio,v_meals,v_chef,v_meals,v_chef)
  on conflict (owner_id) do nothing;
  select * into strict v_provider from private.kitchen_providers where owner_id = v_owner for update;
  if v_provider.status = 'rejected' then
    update private.kitchen_providers set name = v_name, area = v_area, bio = v_bio,
      offers_meals = v_meals, offers_chef = v_chef, requested_meals = v_meals, requested_chef = v_chef,
      status = 'pending' where id = v_provider.id;
  elsif (v_provider.name,v_provider.area,v_provider.bio,v_provider.requested_meals,v_provider.requested_chef)
       is distinct from (v_name,v_area,v_bio,v_meals,v_chef) then
    raise exception 'APPLICATION_ALREADY_EXISTS';
  end if;
  return v_provider.id;
end;
$$;

-- The last word, whatever called it: no new meal, working hours, request, quote
-- or acceptance without a live service. Bookings already agreed are left alone:
-- declining, cancelling and completing keep working.
create function private.guard_kitchen_service() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not private.kitchen_service_live(new.provider_id,
      case when tg_argv[0]='booking' then case to_jsonb(new)->>'kind' when 'meal' then 'meals' else 'chef' end else tg_argv[0] end) then
    raise exception 'SERVICE_PAUSED' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_kitchen_service() from public, anon, authenticated;
create trigger guard_kitchen_service before insert on private.kitchen_batches
for each row execute function private.guard_kitchen_service('meals');
create trigger guard_kitchen_service before insert or update on private.kitchen_chef_hours
for each row execute function private.guard_kitchen_service('chef');
create trigger guard_kitchen_service before insert on private.kitchen_bookings
for each row execute function private.guard_kitchen_service('booking');
create trigger guard_kitchen_service_answer before update of status on private.kitchen_bookings
for each row when (new.status in ('quoted','confirmed') and new.status is distinct from old.status)
execute function private.guard_kitchen_service('booking');

revoke all on function public.kitchen_admin_approve_service(uuid,text,jsonb),
  public.kitchen_admin_pause_service(uuid,text,text) from public, anon;
grant execute on function public.kitchen_admin_approve_service(uuid,text,jsonb),
  public.kitchen_admin_pause_service(uuid,text,text) to authenticated;
notify pgrst,'reload schema';
