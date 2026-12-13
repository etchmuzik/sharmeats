-- New work only. Leave old approvals, jobs, credentials and cash unchanged.
-- Depends on 295 for the shared operator, identity, mobile and KYC gates.
-- Rollback: scripts/rollback-296-driver-readiness.sql plus the captured functions.
set local lock_timeout='3s';

create or replace function public.provision_driver(
  p_profile_id uuid,p_name text,p_phone text,p_vehicle public.vehicle_type default 'scooter',p_plate text default ''
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  rider public.drivers;
  mobile text:=private.partner_mobile(p_phone);
begin
  perform public.require_partner_admin();
  if mobile is null then raise exception 'INVALID_PHONE' using errcode='23514'; end if;
  if p_name is null or length(btrim(p_name)) not between 2 and 80 then raise exception 'INVALID_NAME' using errcode='23514'; end if;
  if p_vehicle is null or length(btrim(p_plate))>20 then raise exception 'INVALID_VEHICLE' using errcode='23514'; end if;
  perform 1 from public.users where id=p_profile_id for update;
  if exists(select 1 from public.merchant_staff where profile_id=p_profile_id) then
    raise exception 'NOT_ELIGIBLE' using errcode='23514';
  end if;
  select * into rider from public.drivers where profile_id=p_profile_id;
  if found then
    if not private.partner_login(p_profile_id,array['driver'])
       or private.partner_mobile(rider.phone) is distinct from mobile then
      raise exception 'NOT_ELIGIBLE' using errcode='23514';
    end if;
    return rider.id;
  end if;
  if not private.partner_login(p_profile_id,array['customer']) then
    raise exception 'NOT_ELIGIBLE' using errcode='23514';
  end if;
  -- Serialize provisioners even when a different login address was supplied.
  -- Compare legacy local-format numbers without rewriting existing profiles.
  perform pg_advisory_xact_lock(hashtextextended('rider:'||mobile,0));
  if exists(select 1 from public.drivers where private.partner_mobile(phone)=mobile) then
    raise exception 'RIDER_PHONE_EXISTS' using errcode='23514';
  end if;
  insert into public.drivers(profile_id,name,phone,vehicle,plate,status,is_verified,is_active)
    values(p_profile_id,btrim(p_name),mobile,p_vehicle,coalesce(btrim(p_plate),''),'offline',false,true)
    returning * into rider;
  update public.users set role='driver',updated_at=now() where id=p_profile_id;
  return rider.id;
end $$;

create or replace function public.admin_set_driver_state(
  p_driver_id uuid,p_verified boolean default null,p_active boolean default null
) returns table(driver_id uuid,is_verified boolean,is_active boolean,status text)
language plpgsql security definer set search_path = '' as $$
declare rider public.drivers;
begin
  perform public.require_partner_admin();
  select * into rider from public.drivers d where d.id=p_driver_id for update;
  if not found then raise exception 'DRIVER_NOT_FOUND' using errcode='23514'; end if;
  if p_verified is true or (p_active is true and coalesce(p_verified,rider.is_verified)) then
    if not private.partner_login(rider.profile_id,array['driver']) then raise exception 'NOT_ELIGIBLE' using errcode='23514'; end if;
    if not private.partner_documents_ready(p_driver_id,'driver') then raise exception 'KYC_INCOMPLETE' using errcode='23514'; end if;
  end if;
  -- Approval and reinstatement are never an instruction to go online.
  return query update public.drivers d
    set is_verified=coalesce(p_verified,d.is_verified),is_active=coalesce(p_active,d.is_active),
        status=case when p_verified is false or p_active is false or not d.is_verified or not d.is_active
                    then 'offline' else d.status end,
        updated_at=now()
    where d.id=p_driver_id returning d.id,d.is_verified,d.is_active,d.status::text;
end $$;

-- The dashboard reads only readiness (no storage paths or credentials).
create function public.admin_rider_readiness()
returns table(driver_id uuid, login_ok boolean, documents_ok boolean, documents jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return query select d.id, private.partner_login(d.profile_id,array['driver']),
    private.partner_documents_ready(d.id,'driver'), coalesce((
      select jsonb_object_agg(k.doc_type,k.status) from (
        select distinct on (doc_type) doc_type,status from public.kyc_documents
        where subject_type='driver' and subject_id=d.id and doc_type in ('national_id','driving_license','vehicle_reg')
        order by doc_type,created_at desc,id desc
      ) k
    ),'{}'::jsonb)
  from public.drivers d;
end $$;

create or replace function private.driver_can_work(p_uid uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.drivers d
    where d.profile_id=p_uid and d.is_verified and d.is_active
      and private.partner_login(p_uid,array['driver'])
      and private.partner_documents_ready(d.id,'driver'))
$$;

create or replace function public.my_driver_state()
returns table(state text,has_live_job boolean)
language sql stable security definer set search_path='' as $$
  select case
    when d.id is null or u.role is distinct from 'driver' then 'not_a_driver'
    when not d.is_active or not private.partner_login(d.profile_id,array['driver']) then 'suspended'
    when not private.driver_can_work(d.profile_id) then 'pending'
    else 'verified' end,
    coalesce(u.role='driver' and private.driver_has_live_job(d.id),false)
  from (select auth.uid() uid) me
  left join public.users u on u.id=me.uid
  left join public.drivers d on d.profile_id=u.id
$$;

-- A replacement starts a new review. Serialize against approval and prevent
-- removing the authority needed to complete a delivery already in progress.
create function private.driver_document_submitted() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.drivers where id=new.subject_id for update;
  if private.driver_has_live_job(new.subject_id) then
    raise exception 'FINISH_DELIVERY_FIRST' using errcode='23514';
  end if;
  update public.drivers set is_verified=false,status='offline'
   where id=new.subject_id and (is_verified or status<>'offline');
  return new;
end $$;
create trigger driver_document_review after insert on public.kyc_documents
  for each row when (new.subject_type='driver' and new.status='pending')
  execute function private.driver_document_submitted();

-- Active jobs may finish even if approval is subsequently removed.
-- The client and driver_ping can both update status. Check both paths here.
create function private.guard_driver_availability() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.status='online' and old.status is distinct from new.status then
    if private.driver_has_live_job(new.id) then
      new.status:='on_job';
    elsif not private.driver_can_work(new.profile_id) then
      if old.status='on_job' then
        new.status:='offline'; -- Never undo a terminal order or COD entry.
      else
        raise exception 'DRIVER_NOT_ELIGIBLE' using errcode='23514';
      end if;
    end if;
  elsif new.status='on_job' and old.status is distinct from new.status
    and not private.driver_has_live_job(new.id) then
    raise exception 'NO_ACTIVE_DELIVERY' using errcode='23514';
  end if;
  return new;
end $$;
create trigger driver_availability_guard before update of status on public.drivers
  for each row execute function private.guard_driver_availability();

-- Do not strand another order behind a still-live offer or an accepted job.
create function private.driver_slot_free(p_driver uuid,p_exclude uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select not private.driver_has_live_job(p_driver) and not exists (
    select from public.order_assignments a join public.orders o on o.id=a.order_id
    where a.driver_id=p_driver and a.id is distinct from p_exclude and a.status='offered'
      and a.offer_expires_at>clock_timestamp() and o.status in ('placed','accepted','preparing','ready'))
$$;

-- Lock a driver's slot at the common manual/auto offer boundary and recheck
-- when the driver accepts. A failed reassignment rolls back the old offer.
create function private.guard_driver_offer() returns trigger
language plpgsql security definer set search_path='' as $$
declare rider public.drivers;
begin
  if tg_op='UPDATE' then
    if old.status=new.status then return new; end if;
    if old.status='accepted' and new.status='reassigned' then
      raise exception 'OFFER_CHANGED' using errcode='23514';
    end if;
  end if;
  if new.status not in ('offered','accepted') then return new; end if;
  select * into rider from public.drivers where id=new.driver_id for update;
  if not found or rider.status is distinct from 'online'
     or rider.current_geo is null or coalesce(rider.last_ping_at,'-infinity') <= now() - make_interval(secs => coalesce(
         (select (value #>> '{}')::integer from public.platform_settings where key='dispatch_max_ping_age_seconds'),300))
     or not private.driver_can_work(rider.profile_id)
     or not private.driver_slot_free(rider.id,new.id) then
    raise exception 'DRIVER_NOT_ELIGIBLE' using errcode='23514';
  end if;
  return new;
end $$;
create trigger driver_offer_guard before insert or update of status on public.order_assignments
  for each row execute function private.guard_driver_offer();

-- Filter before LIMIT so the next eligible driver can be considered in the
-- same sweep. Preserve PostGIS schema, search path, freshness and distance.
do $$
declare
  def text:=pg_get_functiondef('public.nearest_drivers(geography,integer,integer)'::regprocedure);
  marker text:='and d.current_geo is not null';
begin
  if position(marker in def)=0 then raise exception '296: unexpected nearest_drivers definition'; end if;
  execute replace(def,marker,marker||' and private.driver_can_work(d.profile_id) and private.driver_slot_free(d.id,null)');
end $$;

revoke all on function private.driver_document_submitted(),private.guard_driver_availability(),private.guard_driver_offer(),
  private.driver_slot_free(uuid,uuid),private.driver_can_work(uuid) from public,anon,authenticated;
revoke all on function public.admin_rider_readiness(),public.provision_driver(uuid,text,text,public.vehicle_type,text),
  public.admin_set_driver_state(uuid,boolean,boolean),public.my_driver_state() from public,anon;
grant execute on function public.admin_rider_readiness(),public.provision_driver(uuid,text,text,public.vehicle_type,text),
  public.admin_set_driver_state(uuid,boolean,boolean),public.my_driver_state() to authenticated;
notify pgrst,'reload schema';
