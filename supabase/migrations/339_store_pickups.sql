-- Run atomically after 338. Registration submits a hidden company listing.
-- No merchant conversion, account creation, publication or stock changes.
set local lock_timeout = '4s';

-- Retain the reviewed evidence on rollback, independently of the live listing.
create table if not exists private.store_pickup_registrations (
  restaurant_id uuid primary key,
  slug text not null,
  vertical_id text not null check (vertical_id in ('grocery','pharmacy')),
  zone public.zone_type not null,
  site_type text not null check (site_type in ('warehouse','partner')),
  operator_profile_id uuid not null,
  verified_email text not null,
  linked_at timestamptz not null,
  proof_reference text not null check (length(proof_reference) between 6 and 160),
  geo public.geography(Point,4326) not null,
  address text not null,
  phone text not null,
  registered_by uuid not null,
  registered_at timestamptz not null default clock_timestamp()
);
alter table private.store_pickup_registrations enable row level security;
revoke all on private.store_pickup_registrations from public,anon,authenticated;

-- Only the three exact identifiers used by 338. A partner runs a dedicated
-- Sharm Eats pickup point. Their independent listing is never a candidate.
create function private.owned_store_pickup(r public.restaurants) returns boolean
language sql stable set search_path = '' as $$
  select r.merchant_type='own_brand' and exists (
    select from (values ('groceries','grocery'), ('market','grocery'), ('pharmacy','pharmacy')) b(brand,service)
    where b.service=r.vertical_id and r.slug='sharm-eats-'||b.brand||'-'||replace(r.zone::text,'_','-')
  )
$$;

create function private.pickup_operator_eligible(p_profile uuid) returns boolean
language sql stable set search_path = '' as $$
  select private.partner_login(p_profile,array['merchant_staff'])
    and not exists(select from public.drivers where profile_id=p_profile)
    and not exists(select from public.restaurant_claims where profile_id=p_profile and status='pending')
$$;

-- An edited pin, reassigned site or removed operator cannot inherit review.
create function private.store_pickup_current(r public.restaurants) returns boolean
language sql stable set search_path = '' as $$
  select private.owned_store_pickup(r)
    and not private.is_removed('restaurant',r.id)
    and exists (
      select from private.store_pickup_registrations p
      join public.merchant_staff s on s.restaurant_id=p.restaurant_id and s.profile_id=p.operator_profile_id
        and s.staff_role='manager' and s.created_at=p.linked_at
      join auth.users a on a.id=p.operator_profile_id and a.email=p.verified_email
      join public.zones z on z.id=p.zone and z.is_active
      where p.restaurant_id=r.id and p.slug=r.slug and p.vertical_id=r.vertical_id and p.zone=r.zone
        and p.address=r.address and p.phone=r.phone
        and public.st_equals(p.geo::public.geometry,r.geo::public.geometry)
        and public.is_within_service_area(public.st_y(r.geo::public.geometry),public.st_x(r.geo::public.geometry))
        and public.resolve_zone_nearest(r.geo)=r.zone
        and private.pickup_operator_eligible(p.operator_profile_id)
    )
$$;
revoke all on function private.owned_store_pickup(public.restaurants),private.pickup_operator_eligible(uuid),
  private.store_pickup_current(public.restaurants) from public,anon,authenticated;

create function public.admin_register_store_pickup(
  p_restaurant_id uuid, p_operator_profile_id uuid, p_site_type text, p_proof_reference text,
  p_lat double precision, p_lng double precision, p_address text, p_phone text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  venue public.restaurants;
  pin public.geography;
  proof text := btrim(p_proof_reference);
  street text := btrim(p_address);
  mobile text;
  linked timestamptz;
  operator_email text;
begin
  perform private.require_admin_with_code();
  select * into venue from public.restaurants where id=p_restaurant_id for update;
  if not found or private.owned_store_pickup(venue) is not true
     or venue.is_active is not false or venue.is_open is not false or venue.onboarding_status is distinct from 'draft'
     or private.is_removed('restaurant',venue.id)
     or exists(select from private.sample_shops where restaurant_id=venue.id)
     or exists(select from public.restaurant_claims where restaurant_id=venue.id and status='pending') then
    raise exception 'PICKUP_DRAFT_REQUIRED' using errcode='23514';
  end if;
  if exists(select from public.merchant_staff where restaurant_id=venue.id)
     or exists(select from private.store_pickup_registrations where restaurant_id=venue.id) then
    raise exception 'PICKUP_ALREADY_LINKED' using errcode='23514';
  end if;
  if p_site_type is null or p_site_type not in ('warehouse','partner') then
    raise exception 'INVALID_PICKUP_TYPE' using errcode='23514';
  end if;
  if coalesce(length(proof),0) not between 6 and 160 or proof ~ '[[:cntrl:]]' then
    raise exception 'PROOF_REQUIRED' using errcode='23514';
  end if;
  if coalesce(length(street),0) not between 6 and 300 or street ~ '[[:cntrl:]]' then
    raise exception 'INVALID_ADDRESS' using errcode='23514';
  end if;
  mobile := private.partner_mobile(p_phone);
  if mobile is null or p_phone ~ '[[:cntrl:]]' then raise exception 'INVALID_PHONE' using errcode='23514'; end if;
  if public.is_within_service_area(p_lat,p_lng) is not true then
    raise exception 'GEO_OUT_OF_AREA' using errcode='23514';
  end if;
  pin := public.st_setsrid(public.st_makepoint(p_lng,p_lat),4326)::public.geography;
  if public.resolve_zone_nearest(pin) is distinct from venue.zone
     or not exists(select from public.zones where id=venue.zone and is_active) then
    raise exception 'PICKUP_ZONE_MISMATCH' using errcode='23514';
  end if;

  perform 1 from public.users where id=p_operator_profile_id for update;
  if not found or p_operator_profile_id=auth.uid() or private.pickup_operator_eligible(p_operator_profile_id) is not true then
    raise exception 'OPERATOR_NOT_ELIGIBLE' using errcode='23514';
  end if;
  select a.email into strict operator_email from auth.users a where a.id=p_operator_profile_id;
  -- 327 automatically attaches a new manager's unassigned uploads. Do not
  -- transfer a pending application or its files into this company's store.
  perform pg_advisory_xact_lock(hashtextextended('menu-files:'||p_operator_profile_id::text,0));
  if exists(select from private.menu_files where uploaded_by=p_operator_profile_id and restaurant_id is null) then
    raise exception 'OPERATOR_PENDING_UPLOADS' using errcode='23514';
  end if;

  insert into public.merchant_staff(profile_id,restaurant_id,staff_role)
    values(p_operator_profile_id,venue.id,'manager') returning created_at into linked;
  insert into private.store_pickup_registrations(
    restaurant_id,slug,vertical_id,zone,site_type,operator_profile_id,verified_email,linked_at,proof_reference,geo,address,phone,registered_by
  ) values(venue.id,venue.slug,venue.vertical_id,venue.zone,p_site_type,p_operator_profile_id,operator_email,linked,proof,pin,street,mobile,auth.uid());
  update public.restaurants set geo=pin,address=street,phone=mobile,onboarding_status='submitted',updated_at=now()
    where id=venue.id;
  return venue.id;
end $$;

create function public.admin_store_pickups()
returns table(restaurant_id uuid,slug text,name text,vertical_id text,zone text,onboarding_status text,
  is_active boolean,is_open boolean,registered boolean,registration_current boolean,site_type text,
  operator_profile_id uuid,proof_reference text,address text,phone text,lat double precision,lng double precision)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  return query
    select r.id,r.slug,r.name,r.vertical_id,r.zone::text,r.onboarding_status,r.is_active,r.is_open,
      p.restaurant_id is not null,private.store_pickup_current(r),p.site_type,p.operator_profile_id,
      p.proof_reference,r.address,r.phone,public.st_y(r.geo::public.geometry),public.st_x(r.geo::public.geometry)
    from public.restaurants r left join private.store_pickup_registrations p on p.restaurant_id=r.id
    where r.merchant_type='own_brand' and private.owned_store_pickup(r)
      and not private.is_removed('restaurant',r.id)
      and not exists(select from private.sample_shops s where s.restaurant_id=r.id)
    order by r.zone,r.slug;
end $$;
revoke all on function public.admin_register_store_pickup(uuid,uuid,text,text,double precision,double precision,text,text),
  public.admin_store_pickups() from public,anon;
grant execute on function public.admin_register_store_pickup(uuid,uuid,text,text,double precision,double precision,text,text),
  public.admin_store_pickups() to authenticated;

-- Look up one exact verified contact, never a directory or a prefix search.
-- A profile's editable phone/email is not authentication evidence.
create function public.admin_store_operator(p_contact text)
returns table(operator_profile_id uuid,name text)
language plpgsql stable security definer set search_path = '' as $$
declare contact text := lower(btrim(p_contact)); mobile text;
begin
  perform private.require_admin_with_code();
  if coalesce(length(contact),0) not between 3 and 254 or contact ~ '[[:cntrl:]]' then return; end if;
  mobile := private.partner_mobile(contact);
  if mobile is null and position('@' in contact)=0 then return; end if;
  return query
    with matches as materialized (
      select a.id from auth.users a where a.deleted_at is null and
        case when mobile is null then a.email_confirmed_at is not null and lower(a.email)=contact
             else a.phone_confirmed_at is not null and private.partner_mobile(a.phone)=mobile end
      limit 2
    )
    select u.id,u.display_name from matches m join public.users u on u.id=m.id
      where (select count(*) from matches)=1 and private.pickup_operator_eligible(m.id)
        and not exists(select from private.menu_files where uploaded_by=m.id and restaurant_id is null);
end $$;
revoke all on function public.admin_store_operator(text) from public,anon;
grant execute on function public.admin_store_operator(text) to authenticated;

-- Keep the existing third-party approval body and publication trigger, including
-- the full 333/337 readiness checks. Only a current reviewed link can extend
-- the existing approval queue to these owned shops. Fail on unexpected drift.
-- delivery_feasibility gates the true radius but reports rounded metres. Use
-- the same unrounded PostGIS distance before either deterministic tie-break.
do $patch$
declare step record; src text;
begin
  for step in select * from (values
    ('public.approve_restaurant(uuid,text,text)',
      $a$and merchant_type='third_party' and vertical_id in ('food','grocery','pharmacy') for update;$a$,
      $b$and ((merchant_type='third_party' and vertical_id in ('food','grocery','pharmacy'))
      or (merchant_type='own_brand' and vertical_id in ('grocery','pharmacy'))) for update;
  if found and venue.merchant_type='own_brand' then
    perform private.require_admin_with_code();
    if private.store_pickup_current(venue) is not true then raise exception 'PICKUP_REVIEW_REQUIRED' using errcode='23514'; end if;
  end if;$b$),
    ('public.resolve_owned_storefronts(text,uuid)',
      $a$order by brand.key, (r.zone = destination) desc, f.distance_m, r.id;$a$,
      $b$and private.store_pickup_current(r)
    order by brand.key, public.st_distance(r.geo, dropoff), (r.zone = destination) desc, r.id;$b$)
  ) as changes(signature,was,becomes) loop
    src := pg_get_functiondef(step.signature::regprocedure);
    if length(src)-length(replace(src,step.was,''))<>length(step.was) then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,step.was,step.becomes);
  end loop;
end $patch$;

-- Recheck on opening, including reopening an approved listing via the editor.
-- An operator/coordinate change after approval needs review before intake.
create function private.guard_store_pickup_open() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (private.owned_store_pickup(new) or exists(select from private.store_pickup_registrations where restaurant_id=new.id))
     and private.store_pickup_current(new) is not true then
    raise exception 'PICKUP_REVIEW_REQUIRED' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_store_pickup_open() from public,anon,authenticated;
create trigger guard_store_pickup_open before update of is_active,is_open on public.restaurants
  for each row when (new.merchant_type='own_brand' and new.vertical_id in ('grocery','pharmacy')
    and (new.is_active and not old.is_active or new.is_open and not old.is_open))
  execute function private.guard_store_pickup_open();

-- The same operator may be suspended after opening. Check each new order
-- after 157 stamps its actual vertical, without disturbing existing deliveries.
create function private.check_store_pickup_order() returns trigger
language plpgsql security definer set search_path = '' as $$
declare venue public.restaurants;
begin
  select r.* into venue from public.restaurants r
    where r.id=new.restaurant_id and r.merchant_type='own_brand'
      and (private.owned_store_pickup(r) or exists(select from private.store_pickup_registrations p where p.restaurant_id=r.id))
    for update;
  if found and (not venue.is_active or not venue.is_open or venue.onboarding_status<>'approved'
                or private.store_pickup_current(venue) is not true) then
    raise exception 'MERCHANT_CLOSED' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.check_store_pickup_order() from public,anon,authenticated;
create trigger zz_check_store_pickup_order before insert on public.orders
  for each row when (new.vertical_id in ('grocery','pharmacy'))
  execute function private.check_store_pickup_order();

notify pgrst,'reload schema';
