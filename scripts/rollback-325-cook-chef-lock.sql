-- Takes away what 325_cook_chef_lock.sql added. Run it as one transaction.
-- Live services stay live. Anyone with everything paused goes back to review. The
-- checks, dates and pause reasons are lost, and one press approves everything again.
begin;
drop trigger guard_kitchen_service on private.kitchen_batches;
drop trigger guard_kitchen_service on private.kitchen_chef_hours;
drop trigger guard_kitchen_service on private.kitchen_bookings;
drop trigger guard_kitchen_service_answer on private.kitchen_bookings;
create or replace view private.kitchen_provider_cards as
select id, name, area, bio, offers_meals, offers_chef, status from private.kitchen_providers;
do $$ begin
  execute replace(replace(pg_get_functiondef('public.kitchen_catalog()'::regprocedure),' and (p.offers_meals or p.offers_chef)',''),
    ' and private.kitchen_service_live(p.id,''meals'')','');
end $$;
create or replace function public.kitchen_admin_review(p_id uuid, p_approve boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_status text := case when p_approve then 'approved' else 'rejected' end;
begin
  perform public.require_admin();
  if not public.has_verified_mfa_factor(auth.uid()) then
    raise exception 'MFA_ENROLLMENT_REQUIRED: kitchen approvals require a verified second factor'
      using errcode = 'check_violation';
  end if;
  if coalesce(public.auth_aal(), '') <> 'aal2' then
    raise exception 'MFA_REQUIRED: kitchen approvals require a verified second factor'
      using errcode = 'check_violation';
  end if;
  if p_approve is null then raise exception 'DECISION_REQUIRED'; end if;
  update private.kitchen_providers set status = v_status
    where id = p_id and owner_id is not null and status in ('pending',v_status);
  if not found then raise exception 'NO_PENDING_APPLICATION'; end if;
  return p_id;
end;
$$;
create or replace function public.kitchen_admin_applications() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  if not public.has_verified_mfa_factor(auth.uid()) then
    raise exception 'MFA_ENROLLMENT_REQUIRED: kitchen approvals require a verified second factor'
      using errcode = 'check_violation';
  end if;
  if coalesce(public.auth_aal(), '') <> 'aal2' then
    raise exception 'MFA_REQUIRED: kitchen approvals require a verified second factor'
      using errcode = 'check_violation';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(p) order by p.name, p.id), '[]'::jsonb)
    from private.kitchen_provider_cards p where p.status = 'pending');
end;
$$;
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
  insert into private.kitchen_providers(owner_id,name,area,bio,offers_meals,offers_chef)
  values(v_owner,v_name,v_area,v_bio,v_meals,v_chef)
  on conflict (owner_id) do nothing;
  select * into strict v_provider from private.kitchen_providers where owner_id = v_owner for update;
  if v_provider.status = 'rejected' then
    update private.kitchen_providers set name = v_name, area = v_area, bio = v_bio,
      offers_meals = v_meals, offers_chef = v_chef, status = 'pending' where id = v_provider.id;
  elsif (v_provider.name,v_provider.area,v_provider.bio,v_provider.offers_meals,v_provider.offers_chef)
       is distinct from (v_name,v_area,v_bio,v_meals,v_chef) then
    raise exception 'APPLICATION_ALREADY_EXISTS';
  end if;
  return v_provider.id;
end;
$$;
drop function public.kitchen_admin_approve_service(uuid,text,jsonb), public.kitchen_admin_pause_service(uuid,text,text),
  private.guard_kitchen_service(), private.apply_kitchen_reviews(uuid), private.kitchen_service_live(uuid,text);
drop table private.kitchen_service_reviews;
update private.kitchen_providers set status='pending', offers_meals=requested_meals, offers_chef=requested_chef
  where not offers_meals and not offers_chef;
alter table private.kitchen_providers drop constraint kitchen_providers_offer;
alter table private.kitchen_providers add constraint kitchen_providers_check check (offers_meals or offers_chef);
alter table private.kitchen_providers drop column requested_meals, drop column requested_chef;
commit;
notify pgrst,'reload schema';
