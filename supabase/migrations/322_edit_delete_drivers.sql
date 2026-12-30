-- Edit and delete for drivers and driver requests, for admins with their
-- authenticator code.
--
-- Delete erases only a driver nobody relies on yet. One with orders, cash, pay
-- or identity papers is switched off and hidden, so those records stay whole.
-- Undo: scripts/rollback-322-edit-delete-drivers.sql.
set local lock_timeout='3s';

-- Which records an admin hid. Shared with restaurants in a later migration.
create table private.removed_partners (
  kind text not null check (kind in ('driver','restaurant')),
  record_id uuid not null,
  removed_by uuid not null,
  removed_at timestamptz not null default statement_timestamp(),
  primary key (kind, record_id)
);
-- Who changed what and when. Field names only: never the old or new details.
create table private.admin_record_log (
  id bigint generated always as identity primary key,
  admin_id uuid not null,
  action text not null check (action in ('edited','deleted','hidden','restored')),
  kind text not null check (kind in ('driver','driver_request','restaurant','restaurant_login')),
  record_id uuid not null,
  fields text[] not null default '{}',
  created_at timestamptz not null default statement_timestamp()
);
alter table private.removed_partners enable row level security;
alter table private.admin_record_log enable row level security;
revoke all on private.removed_partners, private.admin_record_log from public, anon, authenticated;

-- The usual admin check, plus the code even for an admin who never set one up.
create function private.require_admin_with_code() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  if not public.has_verified_mfa_factor(auth.uid()) or coalesce(public.auth_aal(),'') <> 'aal2' then
    raise exception 'MFA_REQUIRED' using errcode='23514';
  end if;
end $$;

create function private.is_removed(p_kind text, p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from private.removed_partners where kind=p_kind and record_id=p_id)
$$;

create function private.log_admin_change(p_action text, p_kind text, p_id uuid, p_fields text[] default '{}') returns void
language sql security definer set search_path = '' as $$
  insert into private.admin_record_log(admin_id,action,kind,record_id,fields) values(auth.uid(),p_action,p_kind,p_id,p_fields)
$$;

-- What stands in the way of deleting a driver, and whether anything must be kept.
create function private.driver_delete_facts(p_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'live_job', private.driver_has_live_job(p_id)
      or exists(select from public.order_assignments a where a.driver_id=p_id and a.status='offered'
        and (a.offer_expires_at is null or a.offer_expires_at>statement_timestamp()))
      or exists(select from public.delivery_jobs j where j.assigned_driver_id=p_id
        and j.completed_at is null and j.cancelled_at is null and j.returned_at is null),
    'cash_egp', coalesce((select sum(l.delta_egp) from public.driver_cash_ledger l where l.driver_id=p_id),0),
    'keeps_records', exists(select from public.orders where assigned_driver_id=p_id)
      or exists(select from public.order_assignments where driver_id=p_id)
      or exists(select from public.delivery_jobs where assigned_driver_id=p_id)
      or exists(select from public.delivery_proofs where driver_id=p_id)
      or exists(select from public.driver_cash_ledger where driver_id=p_id)
      or exists(select from public.driver_cash_entry_receipts where driver_id=p_id)
      or exists(select from public.driver_cod_limit_events where driver_id=p_id)
      or exists(select from public.driver_cod_overrides where driver_id=p_id)
      or exists(select from public.driver_earnings where driver_id=p_id)
      or exists(select from public.driver_settlements where driver_id=p_id)
      or exists(select from private.delivery_photo_reviews where driver_id=p_id)
      or exists(select from private.delivery_trip_meter where driver_id=p_id)
      or exists(select from public.kyc_documents where subject_type::text='driver' and subject_id=p_id))
$$;

create function public.admin_removed_partners(p_kind text) returns setof uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return query select record_id from private.removed_partners where kind=p_kind;
end $$;

-- Read before Delete or Switch off, so the admin sees what will happen first.
create function public.admin_driver_delete_preview(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  if not exists(select from public.drivers where id=p_id) then raise exception 'DRIVER_NOT_FOUND' using errcode='23514'; end if;
  return private.driver_delete_facts(p_id);
end $$;

create function public.admin_edit_driver(p_id uuid, p_name text, p_phone text, p_vehicle public.vehicle_type, p_plate text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  rider public.drivers;
  v_name text:=btrim(p_name);
  v_plate text:=coalesce(btrim(p_plate),'');
  mobile text;
  changed text[]:='{}';
  recheck boolean;
begin
  perform private.require_admin_with_code();
  select * into rider from public.drivers where id=p_id for update;
  if not found then raise exception 'DRIVER_NOT_FOUND' using errcode='23514'; end if;
  if private.is_removed('driver',p_id) then raise exception 'DRIVER_REMOVED' using errcode='23514'; end if;
  if v_name is null or length(v_name) not between 2 and 80 or v_name ~ '[[:cntrl:]]' then raise exception 'INVALID_NAME' using errcode='23514'; end if;
  if p_vehicle is null or length(v_plate)>20 or v_plate ~ '[[:cntrl:]]' then raise exception 'INVALID_VEHICLE' using errcode='23514'; end if;
  mobile:=private.partner_mobile(p_phone);
  if btrim(p_phone) is not distinct from rider.phone then mobile:=rider.phone; end if;
  if mobile is null then raise exception 'INVALID_PHONE' using errcode='23514'; end if;
  if mobile is distinct from rider.phone then
    perform pg_advisory_xact_lock(hashtextextended('rider:'||mobile,0));
    if exists(select from public.drivers d where d.id<>p_id and private.partner_mobile(d.phone)=mobile) then
      raise exception 'RIDER_PHONE_EXISTS' using errcode='23514';
    end if;
    changed:=changed||'phone'::text;
  end if;
  if v_name is distinct from rider.name then changed:=changed||'name'::text; end if;
  if p_vehicle is distinct from rider.vehicle then changed:=changed||'vehicle'::text; end if;
  if v_plate is distinct from coalesce(rider.plate,'') then changed:=changed||'plate'::text; end if;
  if changed='{}' then return jsonb_build_object('changed',changed,'approval_removed',false); end if;

  -- Name, vehicle and plate were compared with the papers. After a change they
  -- have to be compared again before the driver can take orders.
  recheck:=rider.is_verified and changed && array['name','vehicle','plate'];
  if recheck and (private.driver_delete_facts(p_id)->>'live_job')::boolean then
    raise exception 'DRIVER_ON_JOB' using errcode='23514';
  end if;
  update public.drivers set name=v_name, phone=mobile, vehicle=p_vehicle, plate=v_plate,
    is_verified=is_verified and not recheck, status=case when recheck then 'offline' else status end, updated_at=now()
    where id=p_id;
  perform private.log_admin_change('edited','driver',p_id,changed);
  return jsonb_build_object('changed',changed,'approval_removed',recheck);
end $$;

create function public.admin_delete_driver(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  rider public.drivers;
  facts jsonb;
  login text:='kept';
begin
  perform private.require_admin_with_code();
  select * into rider from public.drivers where id=p_id for update;
  if not found then raise exception 'DRIVER_NOT_FOUND' using errcode='23514'; end if;
  if private.is_removed('driver',p_id) then return jsonb_build_object('result','hidden','login',login); end if;
  facts:=private.driver_delete_facts(p_id);
  if (facts->>'live_job')::boolean then raise exception 'DRIVER_ON_JOB' using errcode='23514'; end if;
  if (facts->>'cash_egp')::bigint<>0 then raise exception 'DRIVER_HOLDS_CASH' using errcode='23514'; end if;

  if (facts->>'keeps_records')::boolean then
    update public.drivers set is_active=false, is_verified=false, status='offline', updated_at=now() where id=p_id;
    insert into private.removed_partners(kind,record_id,removed_by) values('driver',p_id,auth.uid());
    perform private.log_admin_change('hidden','driver',p_id);
    return jsonb_build_object('result','hidden','login',login);
  end if;

  delete from public.driver_applications where provisioned_driver_id=p_id;
  delete from public.drivers where id=p_id;
  -- The login goes too, so the same person can be added again. One that was also
  -- used as a customer goes back to being a customer.
  if exists(select from public.users where id=rider.profile_id and role='driver') then
    if exists(select from public.orders where user_id=rider.profile_id)
       or exists(select from public.support_messages where user_id=rider.profile_id)
       or exists(select from public.support_cases where customer_id=rider.profile_id)
       or exists(select from public.credit_ledger where user_id=rider.profile_id)
       or exists(select from public.delivery_jobs where requester_user_id=rider.profile_id)
       or exists(select from public.merchant_staff where profile_id=rider.profile_id)
       or exists(select from private.kitchen_providers where owner_id=rider.profile_id)
       or exists(select from private.kitchen_bookings where customer_id=rider.profile_id)
       or exists(select from private.meal_groups where host_id=rider.profile_id)
       or exists(select from private.meal_requests where participant=rider.profile_id) then
      update public.users set role='customer', updated_at=now() where id=rider.profile_id;
      login:='customer';
    else
      delete from auth.users where id=rider.profile_id;
      login:='deleted';
    end if;
  end if;
  perform private.log_admin_change('deleted','driver',p_id);
  return jsonb_build_object('result','deleted','login',login);
end $$;

-- Back in the list, still switched off and not approved.
create function public.admin_restore_driver(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  delete from private.removed_partners where kind='driver' and record_id=p_id;
  if not found then raise exception 'DRIVER_NOT_FOUND' using errcode='23514'; end if;
  perform private.log_admin_change('restored','driver',p_id);
end $$;

create function public.admin_edit_rider_application(p_id uuid, p_name text, p_phone text, p_area text, p_vehicle public.vehicle_type)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  app public.driver_applications;
  v_name text:=btrim(p_name);
  v_area text:=nullif(btrim(p_area),'');
  mobile text;
  changed text[]:='{}';
  recheck boolean;
begin
  perform private.require_admin_with_code();
  select * into app from public.driver_applications where id=p_id for update;
  if not found then raise exception 'APPLICATION_NOT_FOUND' using errcode='23514'; end if;
  if app.provisioned_driver_id is not null then raise exception 'APPLICATION_LINKED' using errcode='23514'; end if;
  if v_name is null or length(v_name) not between 2 and 80 or v_name ~ '[[:cntrl:]]' then raise exception 'INVALID_NAME' using errcode='23514'; end if;
  if p_vehicle is null then raise exception 'INVALID_VEHICLE' using errcode='23514'; end if;
  if v_area is distinct from app.city and v_area is distinct from 'other'
     and not exists(select from public.zones z where z.id::text=v_area) then raise exception 'INVALID_AREA' using errcode='23514'; end if;
  mobile:=private.partner_mobile(p_phone);
  if btrim(p_phone) is not distinct from app.phone then mobile:=app.phone; end if;
  if mobile is null then raise exception 'INVALID_PHONE' using errcode='23514'; end if;
  if mobile is distinct from app.phone then changed:=changed||'phone'::text; end if;
  if v_name is distinct from app.full_name then changed:=changed||'name'::text; end if;
  if p_vehicle is distinct from app.vehicle then changed:=changed||'vehicle'::text; end if;
  if v_area is distinct from app.city then changed:=changed||'area'::text; end if;
  if changed='{}' then return jsonb_build_object('changed',changed,'review_again',false); end if;
  -- The acceptance was for the old details.
  recheck:=app.status='approved' and changed && array['phone','name','vehicle'];
  update public.driver_applications set full_name=v_name, phone=mobile, city=v_area, vehicle=p_vehicle,
    status=case when recheck then 'contacted' else status end,
    review_reference=case when recheck then null else review_reference end
    where id=p_id;
  perform private.log_admin_change('edited','driver_request',p_id,changed);
  return jsonb_build_object('changed',changed,'review_again',recheck);
end $$;

create function public.admin_delete_rider_application(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare app public.driver_applications;
begin
  perform private.require_admin_with_code();
  select * into app from public.driver_applications where id=p_id for update;
  if not found then raise exception 'APPLICATION_NOT_FOUND' using errcode='23514'; end if;
  if app.provisioned_driver_id is not null then raise exception 'APPLICATION_LINKED' using errcode='23514'; end if;
  delete from public.driver_applications where id=p_id;
  perform private.log_admin_change('deleted','driver_request',p_id);
end $$;

-- A deleted driver can't be approved, switched on or linked by another route.
create function private.guard_removed_driver() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_removed('driver', case tg_table_name when 'drivers' then (to_jsonb(new)->>'id')::uuid
      else (to_jsonb(new)->>'provisioned_driver_id')::uuid end) then
    raise exception 'DRIVER_REMOVED' using errcode='23514';
  end if;
  return new;
end $$;
create trigger guard_removed_driver before update of is_active,is_verified on public.drivers
for each row when (new.is_active or new.is_verified) execute function private.guard_removed_driver();
create trigger guard_removed_driver_link before update of provisioned_driver_id on public.driver_applications
for each row when (new.provisioned_driver_id is not null and new.provisioned_driver_id is distinct from old.provisioned_driver_id)
execute function private.guard_removed_driver();

-- The 310 body. Someone whose driver record was deleted reads as not accepted.
create or replace function private.rider_application_public_state(p_app public.driver_applications) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p_app.status='approved' and p_app.provisioned_driver_id is not null then
      case when private.is_removed('driver',p_app.provisioned_driver_id) then 'rejected'
        when exists(select from public.drivers d where d.id=p_app.provisioned_driver_id
        and private.driver_can_work(d.profile_id)) then 'verified' else 'onboarding' end
    else p_app.status end
$$;

revoke all on function private.require_admin_with_code(), private.is_removed(text,uuid),
  private.log_admin_change(text,text,uuid,text[]), private.driver_delete_facts(uuid), private.guard_removed_driver()
  from public, anon, authenticated;
revoke all on function public.admin_removed_partners(text), public.admin_driver_delete_preview(uuid),
  public.admin_edit_driver(uuid,text,text,public.vehicle_type,text), public.admin_delete_driver(uuid),
  public.admin_restore_driver(uuid), public.admin_edit_rider_application(uuid,text,text,text,public.vehicle_type),
  public.admin_delete_rider_application(uuid) from public, anon;
grant execute on function public.admin_removed_partners(text), public.admin_driver_delete_preview(uuid),
  public.admin_edit_driver(uuid,text,text,public.vehicle_type,text), public.admin_delete_driver(uuid),
  public.admin_restore_driver(uuid), public.admin_edit_rider_application(uuid,text,text,text,public.vehicle_type),
  public.admin_delete_rider_application(uuid) to authenticated;
notify pgrst,'reload schema';
