-- Public rider interest intake, private receipt/status lookup, admin review.
-- This never provisions an account, approves documents, or makes a rider online.
set local lock_timeout = '3s';

alter table public.driver_applications
  add column receipt_digest bytea,
  add column consent_at timestamptz,
  add column reviewed_at timestamptz,
  add column reviewed_by uuid references public.users(id) on delete set null,
  add column review_reference text;
alter table public.driver_applications drop constraint driver_applications_status_check;
alter table public.driver_applications add constraint driver_applications_status_check
  check (status in ('new','contacted','needs_info','approved','rejected'));
create unique index driver_application_receipt_idx on public.driver_applications(receipt_digest)
  where receipt_digest is not null;
create index driver_application_mobile_recent_idx on public.driver_applications(phone,created_at desc);
create index driver_application_recent_idx on public.driver_applications(created_at desc) where receipt_digest is not null;

-- No client (including an admin client) accesses the raw table. The review RPCs
-- require the same confirmed partner admin gate as rider provisioning and KYC.
-- Legacy rows/decisions remain as-is; these old direct policies have no caller.
revoke all on public.driver_applications from public,anon,authenticated;
drop policy driver_applications_public_insert on public.driver_applications;
drop policy driver_applications_admin_select on public.driver_applications;
drop policy driver_applications_admin_update on public.driver_applications;

create function private.rider_application_public_state(p_app public.driver_applications)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when p_app.status='approved' and p_app.provisioned_driver_id is not null then
      case when exists(select from public.drivers d where d.id=p_app.provisioned_driver_id
        and private.driver_can_work(d.profile_id)) then 'verified' else 'onboarding' end
    else p_app.status end
$$;

-- The caller generates a cryptographically random 32-byte receipt BEFORE the
-- first attempt. Only the digest is stored. A network retry with that receipt
-- is idempotent and does not overwrite the original application's data.
create function public.submit_rider_application(
  p_receipt text,p_name text,p_phone text,p_area text,p_vehicle public.vehicle_type,p_consent boolean
) returns text language plpgsql security definer set search_path = '' as $$
declare
  receipt bytea;
  mobile text;
  existing public.driver_applications;
begin
  if p_receipt is null or p_receipt !~ '^[a-f0-9]{64}$' then
    raise exception 'APPLICATION_INVALID' using errcode='23514';
  end if;
  receipt:=sha256(convert_to(p_receipt,'UTF8'));
  -- Concurrent retries serialize on the receipt, not the applicant's data.
  perform pg_advisory_xact_lock(hashtextextended('rider-application-receipt:'||encode(receipt,'hex'),0));
  select * into existing from public.driver_applications a where a.receipt_digest=receipt;
  if found then return private.rider_application_public_state(existing); end if;
  if p_phone is null or length(p_phone)>40 then raise exception 'APPLICATION_INVALID' using errcode='23514'; end if;
  mobile:=private.partner_mobile(p_phone);
  if p_consent is distinct from true or p_name is null or length(btrim(p_name)) not between 2 and 80
     or p_name ~ '[[:cntrl:]]' or mobile is null or p_area is null
     or length(p_area)>50 or (p_area<>'other' and not exists(select from public.zones z where z.id::text=p_area))
     or p_vehicle is null or p_vehicle not in ('scooter','motorbike','car') then
    raise exception 'APPLICATION_INVALID' using errcode='23514';
  end if;
  -- A second browser cannot retrieve or replace an applicant's original record
  -- by knowing a phone number. Limit unsolicited applications per number but
  -- allow a legitimate retry from another browser if its private key was lost.
  perform pg_advisory_xact_lock(hashtextextended('rider-application-mobile:'||mobile,0));
  if (select count(*) from public.driver_applications a where a.phone=mobile
      and a.created_at>=now()-interval '24 hours')>=3 then
    raise exception 'APPLICATION_UNAVAILABLE' using errcode='23514';
  end if;
  -- Bound anonymous admission volume without relying on a spoofable client IP.
  -- The WhatsApp help route remains available if the public intake is saturated.
  perform pg_advisory_xact_lock(hashtextextended('rider-application-admission',0));
  if (select count(*) from public.driver_applications a where a.receipt_digest is not null
      and a.created_at>=now()-interval '1 hour')>=120 then
    raise exception 'APPLICATION_UNAVAILABLE' using errcode='23514';
  end if;
  insert into public.driver_applications(full_name,phone,city,vehicle,receipt_digest,consent_at)
    values(btrim(p_name),mobile,p_area,p_vehicle,receipt,clock_timestamp());
  return 'new';
end $$;

-- No names, contact numbers, application IDs, dates or documents; possession of
-- the high-entropy private receipt is necessary even to check status.
create function public.get_rider_application_status(p_receipt text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare app public.driver_applications;
begin
  if p_receipt is null or p_receipt !~ '^[a-f0-9]{64}$' then return null; end if;
  select * into app from public.driver_applications a where a.receipt_digest=sha256(convert_to(p_receipt,'UTF8'));
  if not found then return null; end if;
  return private.rider_application_public_state(app);
end $$;

-- All application updates are operator-authorized. No raw receipt digest,
-- credential, private documents or unrelated applicant data is returned.
create function public.admin_rider_applications(p_include_closed boolean default false,p_offset integer default 0)
returns table(application_id uuid,full_name text,phone text,area text,vehicle text,
  status text,created_at timestamptz,reviewed_at timestamptz,provisioned_driver_id uuid,
  matching_driver_id uuid,public_state text,total_count bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return query with candidates as (
    select a.*,private.rider_application_public_state(a) as state from public.driver_applications a
  ), page as (
    select a.*,count(*) over() as page_total from candidates a
    where coalesce(p_include_closed,false) or a.state not in ('rejected','verified')
    order by a.created_at desc,a.id limit 100 offset greatest(coalesce(p_offset,0),0)
  ) select a.id,a.full_name,a.phone,a.city,a.vehicle::text,a.status,a.created_at,a.reviewed_at,a.provisioned_driver_id,
    (select case when count(*)=1 then (array_agg(d.id))[1] else null end from public.drivers d
      where private.partner_mobile(d.phone)=private.partner_mobile(a.phone)),a.state,a.page_total
    from page a order by a.created_at desc,a.id;
end $$;

create function public.admin_review_rider_application(p_application_id uuid,p_status text,p_reference text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare app public.driver_applications;
begin
  perform public.require_partner_admin();
  select * into app from public.driver_applications a where a.id=p_application_id for update;
  if not found then raise exception 'APPLICATION_NOT_FOUND' using errcode='23514'; end if;
  if p_status is null or p_status not in ('contacted','needs_info','approved','rejected')
      or app.provisioned_driver_id is not null or app.status='rejected' then
    raise exception 'APPLICATION_CHANGED' using errcode='23514';
  end if;
  if p_status='approved' and (p_reference is null or length(btrim(p_reference)) not between 6 and 160
      or p_reference ~ '[[:cntrl:]]') then
    raise exception 'APPLICATION_PROOF_REQUIRED' using errcode='23514';
  end if;
  update public.driver_applications set status=p_status,reviewed_at=clock_timestamp(),reviewed_by=auth.uid(),
    review_reference=case when p_status='approved' then btrim(p_reference) else null end
    where id=app.id;
end $$;

-- Link only an accepted intake to the corresponding existing driver record.
-- Account provisioning and actual work eligibility remain separate gated paths.
create function public.admin_link_rider_application(p_application_id uuid,p_driver_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare app public.driver_applications; rider public.drivers;
begin
  perform public.require_partner_admin();
  select * into app from public.driver_applications a where a.id=p_application_id for update;
  if not found or app.status<>'approved' or app.review_reference is null then
    raise exception 'APPLICATION_CHANGED' using errcode='23514';
  end if;
  if app.provisioned_driver_id=p_driver_id then return; end if;
  select * into rider from public.drivers d where d.id=p_driver_id for update;
  if not found or app.provisioned_driver_id is not null or private.partner_mobile(app.phone) is null
      or private.partner_mobile(rider.phone) is distinct from private.partner_mobile(app.phone)
      or not private.partner_login(rider.profile_id,array['driver'])
      or exists(select from public.driver_applications a where a.provisioned_driver_id=rider.id) then
    raise exception 'APPLICATION_DRIVER_MISMATCH' using errcode='23514';
  end if;
  update public.driver_applications set provisioned_driver_id=rider.id where id=app.id;
end $$;

revoke all on function private.rider_application_public_state(public.driver_applications) from public,anon,authenticated;
revoke all on function public.submit_rider_application(text,text,text,text,public.vehicle_type,boolean),
  public.get_rider_application_status(text),public.admin_rider_applications(boolean,integer),
  public.admin_review_rider_application(uuid,text,text),public.admin_link_rider_application(uuid,uuid)
  from public,anon,authenticated;
grant execute on function public.submit_rider_application(text,text,text,text,public.vehicle_type,boolean),
  public.get_rider_application_status(text) to anon,authenticated;
grant execute on function public.admin_rider_applications(boolean,integer),public.admin_review_rider_application(uuid,text,text),
  public.admin_link_rider_application(uuid,uuid) to authenticated;
notify pgrst,'reload schema';
