-- Partners sign themselves up, from one link to a working login.
--
-- 1. partner-join turns a confirmed phone number on the Join page into a login
--    and a hidden shop or a driver. The number is confirmed with the same
--    WhatsApp code customers sign in with.
-- 2. A restaurant that signed itself up opens by itself once its login, terms,
--    payout, map pin and five priced dishes are in and nothing changed for half
--    an hour. It appears closed, and its owner opens it for orders. Anything that
--    looks like a test, a copy or a mistake waits for an admin instead.
-- 3. Drivers can work before their papers were seen, unless a paper was refused.
-- 4. The same choice for cooks and chefs.
--
-- Three switches decide 2, 3 and 4. They start in the position that changes
-- nothing. A listing that was imported, claimed, hidden, rejected or removed never
-- opens by itself. Groceries and pharmacies keep every check of 333.
-- Undo: scripts/rollback-334-partner-autopilot.sql.
set local lock_timeout='3s';

insert into public.platform_settings(key,value) values
  ('partners_open_themselves','false'), ('driver_papers_first','true'), ('cook_papers_first','true')
on conflict (key) do nothing;

-- A missing or odd value is read as the careful one.
create function private.partner_switch(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p_key='partners_open_themselves' then coalesce((select value='true'::jsonb from public.platform_settings where key=p_key),false)
    else coalesce((select value<>'false'::jsonb from public.platform_settings where key=p_key),true) end
$$;

-- The careful direction needs an admin. The other one also needs their code.
create function public.admin_set_partner_switch(p_key text,p_on boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_on is null or p_key is null or p_key not in ('partners_open_themselves','driver_papers_first','cook_papers_first') then
    raise exception 'UNKNOWN_SWITCH' using errcode='23514';
  end if;
  if p_on=(p_key='partners_open_themselves') then perform private.require_admin_with_code();
  else perform public.require_partner_admin(); end if;
  insert into public.platform_settings(key,value) values(p_key,to_jsonb(p_on))
    on conflict (key) do update set value=excluded.value;
end $$;

-- Papers seen by hand ------------------------------------------------------------
-- Someone saw the papers in person or on WhatsApp. For a driver it holds for that
-- name, number and vehicle: a change of any of them needs a new look.
create table private.papers_seen(
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('driver','restaurant')),
  record_id uuid not null,
  about text not null,
  note text not null check (char_length(note) between 3 and 300),
  seen_by uuid not null,
  seen_at timestamptz not null default clock_timestamp()
);
create index papers_seen_record on private.papers_seen(kind,record_id,id desc);
alter table private.papers_seen enable row level security;
revoke all on private.papers_seen from public,anon,authenticated;

create function private.papers_about(p_kind text,p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case p_kind
    when 'driver' then (select md5(jsonb_build_array(lower(btrim(name)),private.partner_mobile(phone),vehicle,lower(btrim(plate)))::text) from public.drivers where id=p_id)
    when 'restaurant' then (select md5(jsonb_build_array(lower(btrim(name)),vertical_id)::text) from public.restaurants where id=p_id) end
$$;
create function private.papers_seen_at(p_kind text,p_id uuid) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select max(seen_at) from private.papers_seen where kind=p_kind and record_id=p_id and about=private.papers_about(p_kind,p_id)
$$;
create function public.admin_record_papers_seen(p_kind text,p_id uuid,p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare what text;
begin
  perform private.require_admin_with_code();
  if p_kind in ('driver','restaurant') and not private.is_removed(p_kind,p_id) then what:=private.papers_about(p_kind,p_id); end if;
  if what is null then raise exception 'PARTNER_NOT_FOUND' using errcode='23514'; end if;
  if p_note is null or char_length(btrim(p_note)) not between 3 and 300 then raise exception 'NOTE_REQUIRED' using errcode='23514'; end if;
  insert into private.papers_seen(kind,record_id,about,note,seen_by) values(p_kind,p_id,what,btrim(p_note),auth.uid());
end $$;

-- Drivers ------------------------------------------------------------------------
create function private.driver_paper_refused(p_driver uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from (select distinct on (doc_type) status from public.kyc_documents
    where subject_type::text='driver' and subject_id=p_driver order by doc_type,created_at desc,id desc) latest where status::text='rejected')
$$;
create function private.driver_papers_ok(p_driver uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.partner_documents_ready(p_driver,'driver')
    or not private.driver_paper_refused(p_driver)
      and (not private.partner_switch('driver_papers_first') or private.papers_seen_at('driver',p_driver) is not null)
$$;
do $patch$
declare item record; def text;
begin
  for item in select * from (values
    ('private.driver_can_work(uuid)',$a$private.partner_documents_ready(d.id,'driver')$a$,'private.driver_papers_ok(d.id)'),
    ('public.admin_set_driver_state(uuid,boolean,boolean)',$a$private.partner_documents_ready(p_driver_id,'driver')$a$,'private.driver_papers_ok(p_driver_id)'),
    -- Only an opening that this file makes itself goes past the admin check.
    ('private.guard_partner_publication()',$a$    perform public.require_partner_admin();$a$,
      $b$    if not private.opening_by_itself(new.id) then perform public.require_partner_admin(); end if;$b$)
  ) c(fn,was,becomes) loop
    def:=pg_get_functiondef(item.fn::regprocedure);
    if length(def)-length(replace(def,item.was,''))<>length(item.was) then raise exception 'Unexpected body: %',item.fn; end if;
    execute replace(def,item.was,item.becomes);
  end loop;
end $patch$;

-- What the Riders page reads. The new column says whether they may start now.
drop function public.admin_rider_readiness();
create function public.admin_rider_readiness() returns table(driver_id uuid,login_ok boolean,documents_ok boolean,documents jsonb,can_start boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return query select d.id,private.partner_login(d.profile_id,array['driver']),private.partner_documents_ready(d.id,'driver'),coalesce((
      select jsonb_object_agg(k.doc_type,k.status) from (
        select distinct on (doc_type) doc_type,status from public.kyc_documents
        where subject_type='driver' and subject_id=d.id and doc_type in ('national_id','driving_license','vehicle_reg')
        order by doc_type,created_at desc,id desc) k),'{}'::jsonb),
    private.driver_papers_ok(d.id)
  from public.drivers d;
end $$;
revoke all on function public.admin_rider_readiness() from public,anon,authenticated;
grant execute on function public.admin_rider_readiness() to authenticated;

-- Cooks and chefs ----------------------------------------------------------------
-- How they are paid and the terms are always ticked. Identity and the health
-- certificate wait only while the switch says papers later, and a service without
-- a certificate stops by itself when the switch goes back.
alter table private.kitchen_service_reviews alter column health_valid_until drop not null;
do $patch$
declare item record; def text;
begin
  for item in select * from (values
    ('public.kitchen_admin_approve_service(uuid,text,jsonb)',$a$  if coalesce(p_checks,'{}') @> '{"identity":true,"health_certificate":true,"payment":true,"terms":true}' is not true then$a$,
      $b$  if coalesce(p_checks,'{}') @> (case when private.partner_switch('cook_papers_first') or p_checks ? 'health_valid_until'
       then '{"identity":true,"health_certificate":true,"payment":true,"terms":true}' else '{"payment":true,"terms":true}' end)::jsonb is not true then$b$),
    ('public.kitchen_admin_approve_service(uuid,text,jsonb)',$a$  if valid_until is null or not isfinite(valid_until)
     or valid_until <= (statement_timestamp() at time zone 'Africa/Cairo')::date then$a$,
      $b$  if (private.partner_switch('cook_papers_first') or p_checks ? 'health_valid_until') and (valid_until is null or not isfinite(valid_until)
     or valid_until <= (statement_timestamp() at time zone 'Africa/Cairo')::date) then$b$),
    ('private.kitchen_service_live(uuid,text)',$a$      and r.health_valid_until >= (statement_timestamp() at time zone 'Africa/Cairo')::date)$a$,
      $b$      and case when r.health_valid_until is null then not private.partner_switch('cook_papers_first')
        else r.health_valid_until >= (statement_timestamp() at time zone 'Africa/Cairo')::date end)$b$)
  ) c(fn,was,becomes) loop
    def:=pg_get_functiondef(item.fn::regprocedure);
    if length(def)-length(replace(def,item.was,''))<>length(item.was) then raise exception 'Unexpected body: %',item.fn; end if;
    execute replace(def,item.was,item.becomes);
  end loop;
end $patch$;

-- Restaurants that open by themselves ----------------------------------------------
-- Only the restaurants listed here can. A row is written when an owner makes a
-- new listing, never for one that was already ours.
create table private.self_opening(
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  added_at timestamptz not null default clock_timestamp(),
  menu_seen text,          -- what the menu looked like at the last check
  ready_since timestamptz, -- complete and unchanged since then
  held text[] not null default '{}', -- why it waits for an admin
  opening_tx bigint,       -- the transaction that opens it, and no other
  opened_at timestamptz,
  stopped_at timestamptz,
  stopped_why text
);
alter table private.self_opening enable row level security;
revoke all on private.self_opening from public,anon,authenticated;

create function private.opening_by_itself(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.partner_switch('partners_open_themselves') and exists(select from private.self_opening s
    where s.restaurant_id=p_id and s.stopped_at is null and s.opening_tx=txid_current())
$$;

create function private.plain_name(p_name text) returns text
language sql immutable set search_path = '' as $$
  with n as (select translate(lower(p_name),'أإآٱةىؤئ','ااااهيوي') as t),
  words as (select regexp_replace(regexp_replace(t,'\m(restaurant|cafe|café|coffee|kitchen|sharm|el|al|the|مطعم|كافيه|قهوه|مطبخ|شرم)\M','','g'),'[^a-z0-9ء-ي٠-٩]','','g') as short,
    regexp_replace(t,'[^a-z0-9ء-ي٠-٩]','','g') as whole from n)
  select coalesce(nullif(short,''),whole) from words
$$;

-- What the owner still has to do, in the words the pages use.
create function private.opening_missing(v public.restaurants) returns text[]
language sql stable security definer set search_path = '' as $$
  select array_remove(array[
    case when not exists(select from public.merchant_staff s where s.restaurant_id=v.id and s.staff_role in ('owner','manager')
      and private.partner_login(s.profile_id,array['merchant_staff'])) then 'login' end,
    case when v.terms_accepted_at is null or not private.partner_terms_known(v.terms_version) then 'terms' end,
    case when not private.partner_payee_ready(v) then 'payout' end,
    case when v.geo is null then 'pin' end,
    -- A shop's products are only on sale after their review, which is not the owner's step.
    case when (select count(*) from public.menu_items m where m.restaurant_id=v.id and m.price_egp>0 and (m.is_available or v.vertical_id<>'food'))
      <case v.vertical_id when 'food' then 5 else 1 end then 'dishes' end,
    case when v.vertical_id='food' and private.restaurant_papers_missing(v.id) then 'papers' end],null)
$$;

-- What a person should look at first. Every one of these can also be innocent.
create function private.opening_doubts(v public.restaurants) returns text[]
language sql stable security definer set search_path = '' as $$
  select array_remove(array[
    case when exists(select from public.restaurants o where o.id<>v.id and o.vertical_id=v.vertical_id
      and length(private.plain_name(v.name))>=3 and length(private.plain_name(o.name))>=3
      and (position(private.plain_name(v.name) in private.plain_name(o.name))>0 or position(private.plain_name(o.name) in private.plain_name(v.name))>0)) then 'similar_name' end,
    case when v.name ~* '\m(test|testing|demo|asdf|qwerty|تجربه|تجربة|اختبار)\M' or exists(select from public.menu_items m where m.restaurant_id=v.id
      and m.name ~* '\m(test|testing|demo|asdf|qwerty|تجربه|تجربة|اختبار)\M') then 'test_words' end,
    case when exists(select from public.menu_items m where m.restaurant_id=v.id and m.is_available and m.price_egp not between 5 and 3000) then 'odd_price' end,
    case when exists(select from public.restaurants o where o.id<>v.id and private.partner_mobile(o.phone)=private.partner_mobile(v.phone)) then 'shared_phone' end,
    case when exists(select from public.restaurants o where o.id<>v.id and (private.partner_mobile(o.payout_wallet)=private.partner_mobile(v.payout_wallet)
      or upper(regexp_replace(o.payout_iban,'[[:space:]]','','g'))=upper(regexp_replace(v.payout_iban,'[[:space:]]','','g')))) then 'shared_payout' end],null)
$$;

-- Rows for new listings. apply_as_restaurant is the only way in that writes a new
-- restaurant as 'submitted'. A claim or a counter sign-up of an old listing updates one.
create function private.note_new_listing() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name='restaurants' then insert into private.self_opening(restaurant_id) values(new.id) on conflict do nothing;
  elsif new.created_listing then insert into private.self_opening(restaurant_id) values(new.restaurant_id) on conflict do nothing;
  end if;
  return null;
end $$;
create trigger note_new_listing after insert on public.restaurants
for each row when (new.onboarding_status='submitted' and new.vertical_id='food' and new.merchant_type='third_party') execute function private.note_new_listing();
create trigger note_new_listing after insert on private.on_the_spot_onboardings
for each row execute function private.note_new_listing();
-- Applications sent in before today are not listed. They keep waiting for an admin's tap.

-- Hidden or refused by a person: it never opens by itself again.
create function private.stop_self_opening() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.self_opening set stopped_at=clock_timestamp(),stopped_why=case when new.onboarding_status='rejected' then 'rejected' else 'hidden' end
    where restaurant_id=new.id and stopped_at is null;
  return null;
end $$;
create trigger stop_self_opening after update of is_active,onboarding_status on public.restaurants
for each row when (old.is_active and not new.is_active or new.onboarding_status='rejected' and old.onboarding_status is distinct from 'rejected')
execute function private.stop_self_opening();

create function private.open_ready_restaurants() returns integer
language plpgsql security definer set search_path = '' as $$
declare s private.self_opening; v public.restaurants; why text[]; menu text; opened integer:=0; problem text;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('open-ready-restaurants',0)) then return 0; end if;
  for s in select o.* from private.self_opening o join public.restaurants r on r.id=o.restaurant_id
    where o.stopped_at is null and o.opened_at is null and r.onboarding_status='submitted' and not r.is_active
      and r.vertical_id='food' and r.merchant_type='third_party' and not private.is_removed('restaurant',r.id)
    order by o.ready_since nulls last,o.added_at
  loop
    select * into v from public.restaurants where id=s.restaurant_id for update skip locked;
    if not found then continue; end if;
    if private.opening_missing(v)<>'{}' then
      update private.self_opening set ready_since=null,menu_seen=null,held='{}' where restaurant_id=v.id and (ready_since is not null or held<>'{}');
      continue;
    end if;
    -- A different valid payout account or pickup pin must restart the same
    -- quiet period as a price edit. Keep only the fingerprint, not the details.
    select md5(jsonb_build_array(v.name,v.phone,v.geo::text,v.terms_version,v.terms_accepted_at,
      v.payout_method,v.payout_holder,v.payout_wallet,v.payout_bank_name,v.payout_iban,
      jsonb_agg(jsonb_build_array(m.id,m.name,m.price_egp,m.is_available) order by m.id))::text)
      into menu from public.menu_items m where m.restaurant_id=v.id;
    if menu is distinct from s.menu_seen then
      update private.self_opening set menu_seen=menu,ready_since=clock_timestamp() where restaurant_id=v.id;
      continue; -- still being written
    end if;
    if s.ready_since>clock_timestamp()-interval '30 minutes' then continue; end if;
    why:=private.opening_doubts(v);
    if not private.partner_switch('partners_open_themselves') then why:=why||'switched_off'::text;
    elsif why='{}' and (select count(*) from private.self_opening where opened_at>clock_timestamp()-interval '24 hours')>=5 then why:=array['many_today'];
    end if;
    if why='{}' then
      begin
        update private.self_opening set opening_tx=txid_current() where restaurant_id=v.id;
        update public.restaurants set onboarding_status='approved',is_active=true,is_open=false,onboarding_rejection_reason=null,updated_at=now() where id=v.id;
        update private.self_opening set opened_at=clock_timestamp(),held='{}',opening_tx=null where restaurant_id=v.id;
        opened:=opened+1;
        perform private.feed('🟢 '||private.feed_shop(v.id)||' opened by itself. If it should not be there, press Hide','/partners/',true);
        continue;
      exception when others then
        get stacked diagnostics problem=message_text;
        raise warning 'opening failed: %',problem;
        why:=array['refused'];
      end;
    end if;
    if why is distinct from s.held then
      update private.self_opening set held=why where restaurant_id=v.id;
      perform private.feed('🟡 '||private.feed_shop(v.id)||' is complete and waits for you','/partners/',true);
    end if;
  end loop;
  return opened;
end $$;

-- The pages say what is true today, not what was true when they were built.
create function public.partner_rules() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('driver_papers_first',private.partner_switch('driver_papers_first'),'cook_papers_first',private.partner_switch('cook_papers_first'))
$$;
do $patch$
declare def text:=pg_get_functiondef('public.partner_onboarding_checklist(uuid)'::regprocedure); was text:='  ) || private.service_checklist(venue);';
begin
  if length(def)-length(replace(def,was,''))<>length(was) then raise exception 'Unexpected checklist'; end if;
  execute replace(def,was,$b$  ) || private.service_checklist(venue) || private.opening_checklist(venue);$b$);
end $patch$;
-- Only what the owner may see: never why a person looks at it first.
create function private.opening_checklist(v public.restaurants) returns jsonb
language sql stable security definer set search_path = '' as $$
  -- Counter sign-up creates a Food listing before assigning the shop's service.
  select case when v.vertical_id<>'food' or v.merchant_type<>'third_party' or s.restaurant_id is null
      or s.stopped_at is not null or not private.partner_switch('partners_open_themselves') then '{}'::jsonb
    else jsonb_build_object('opens_itself',s.held='{}','dishes_needed',5) end
  from (select 1) one left join private.self_opening s on s.restaurant_id=v.id
$$;

create function public.admin_hide_partner(p_restaurant_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  update public.restaurants set is_active=false,is_open=false,updated_at=now() where id=p_restaurant_id;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  update private.self_opening set stopped_at=clock_timestamp(),stopped_why='hidden' where restaurant_id=p_restaurant_id and stopped_at is null;
end $$;

-- From the Join page to a login -----------------------------------------------------
-- One row per try. The person's phone account, confirmed by a WhatsApp code, asks;
-- the partner login is a new account, so ordering food stays apart from working.
create table private.partner_joins(
  id uuid primary key default gen_random_uuid(),
  asked_by uuid not null,
  kind text not null check (kind in ('restaurant','driver','grocery','pharmacy')),
  phone text not null,
  details jsonb not null,
  login text not null,
  consent_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  profile_id uuid,
  record_id uuid,
  finished_at timestamptz,
  waits_for_team text
);
create index partner_joins_phone on private.partner_joins(phone,created_at desc);
create index partner_joins_recent on private.partner_joins(created_at desc);
create unique index partner_joins_unfinished on private.partner_joins(phone,kind) where finished_at is null;
alter table private.partner_joins enable row level security;
revoke all on private.partner_joins from public,anon,authenticated;

-- Checks everything before a login is made. Called by partner-join only.
create function public.partner_join_begin(p_asker uuid,p_kind text,p_details jsonb) returns table(join_id uuid,login text,display_name text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  mobile text; person text:=btrim(p_details->>'name'); shop text:=btrim(p_details->>'shop'); area text:=p_details->>'area';
  lat double precision; lng double precision; spot text:=btrim(p_details->>'address'); clean jsonb; known private.partner_joins; address text;
begin
  select private.partner_mobile('+'||ltrim(a.phone,'+')) into mobile from auth.users a join public.users u on u.id=a.id
    where a.id=p_asker and a.phone_confirmed_at is not null and a.is_anonymous is false and a.deleted_at is null
      and (a.banned_until is null or a.banned_until<=now()) and not u.is_blocked;
  if mobile is null then raise exception 'PHONE_NOT_CONFIRMED' using errcode='23514'; end if;
  if p_kind is null or p_kind not in ('restaurant','driver','grocery','pharmacy') or p_details->'consent' is distinct from 'true'::jsonb
     or person is null or length(person) not between 2 and 80 or person ~ '[[:cntrl:]]' then
    raise exception 'JOIN_INVALID' using errcode='23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('partner-join:'||mobile,0));
  address:=case when p_kind='driver' then '0'||substr(mobile,4)||'@sharmeats.com' else 'owner-'||substr(mobile,2)||'@owners.sharmeats.online' end;

  -- Made a login here and never used it: the same one again, with a new link.
  select * into known from private.partner_joins j where j.phone=mobile and j.kind=p_kind and j.finished_at is not null order by j.finished_at desc limit 1;
  if found and exists(select from auth.users a where a.id=known.profile_id and a.last_sign_in_at is null)
     and private.login_belongs(case p_kind when 'driver' then 'driver' else 'restaurant' end,known.record_id,known.profile_id) then
    update private.partner_joins j set asked_by=p_asker where j.id=known.id;
    return query select known.id,known.login,known.details->>'name';
    return;
  end if;

  if p_kind='driver' then
    if p_details->>'vehicle' is null or p_details->>'vehicle' not in ('scooter','motorbike','car')
       or length(btrim(coalesce(p_details->>'plate',''))) not between 2 and 20 or p_details->>'plate' ~ '[[:cntrl:]]'
       or p_details->'licensed' is distinct from 'true'::jsonb then
      raise exception 'JOIN_INVALID' using errcode='23514';
    end if;
    if exists(select from public.drivers d where private.partner_mobile(d.phone)=mobile) then raise exception 'ACCOUNT_EXISTS' using errcode='23514'; end if;
    clean:=jsonb_build_object('name',person,'vehicle',p_details->>'vehicle','plate',btrim(p_details->>'plate'),'licensed',true);
  else
    if shop is null or length(shop) not between 2 and 120 or shop ~ '[[:cntrl:]]' or private.plain_name(shop)=''
       or area is null or not exists(select from public.zones z where z.id::text=area and z.is_active) or length(spot)>300 then
      raise exception 'JOIN_INVALID' using errcode='23514';
    end if;
    if jsonb_typeof(p_details->'lat')='number' and jsonb_typeof(p_details->'lng')='number' then
      lat:=(p_details->>'lat')::double precision; lng:=(p_details->>'lng')::double precision;
      if public.is_within_service_area(lat,lng) is not true then raise exception 'GEO_OUT_OF_AREA' using errcode='23514'; end if;
    elsif coalesce(length(spot),0)<5 then raise exception 'LOCATION_REQUIRED' using errcode='23514';
    end if;
    if exists(select from public.restaurants r where private.plain_name(r.name)=private.plain_name(shop)
        and r.vertical_id=case p_kind when 'restaurant' then 'food' else p_kind end
        and not private.is_removed('restaurant',r.id) and not exists(select from private.sample_shops x where x.restaurant_id=r.id)) then
      raise exception 'ALREADY_LISTED' using errcode='23514';
    end if;
    clean:=jsonb_build_object('name',person,'shop',shop,'area',area,'address',nullif(spot,''),'lat',lat,'lng',lng);
  end if;
  -- An account of that name which this page didn't make is never taken over.
  if exists(select from auth.users a where a.email=address and not exists(select from private.partner_joins j
      where j.phone=mobile and j.kind=p_kind and j.finished_at is null and a.raw_app_meta_data->>'partner_join'=j.id::text)) then
    raise exception 'ACCOUNT_EXISTS' using errcode='23514';
  end if;

  update private.partner_joins j set details=clean,asked_by=p_asker,consent_at=clock_timestamp()
    where j.phone=mobile and j.kind=p_kind and j.finished_at is null returning * into known;
  if not found then
    perform pg_advisory_xact_lock(hashtextextended('partner-join-admission',0));
    if (select count(*) from private.partner_joins j where j.phone=mobile and j.created_at>now()-interval '24 hours')>=4
       or (select count(*) from private.partner_joins j where j.created_at>now()-interval '1 hour')>=60 then
      raise exception 'JOIN_UNAVAILABLE' using errcode='23514';
    end if;
    insert into private.partner_joins(asked_by,kind,phone,details,login,consent_at)
      values(p_asker,p_kind,mobile,clean,address,clock_timestamp()) returning * into known;
  end if;
  return query select known.id,known.login,known.details->>'name';
end $$;

-- Gives the new login its driver or hidden shop, and a one-time link to open it.
-- Repeating it makes nothing twice.
create function public.partner_join_finish(p_asker uuid,p_join uuid) returns table(kind text,secret text,waits boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  j private.partner_joins; who uuid; link_kind text; record uuid; base text; new_slug text; d jsonb; doubt text;
  token text:=encode(extensions.gen_random_bytes(20),'hex'); link_salt bytea:=extensions.gen_random_bytes(32); proof text;
begin
  select * into j from private.partner_joins where id=p_join and asked_by=p_asker for update;
  if not found then raise exception 'JOIN_INVALID' using errcode='23514'; end if;
  d:=j.details;
  link_kind:=case j.kind when 'driver' then 'driver' else 'restaurant' end;
  select a.id into who from auth.users a where a.email=j.login and a.raw_app_meta_data->>'partner_join'=j.id::text and a.last_sign_in_at is null;
  if who is null then raise exception 'ACCOUNT_EXISTS' using errcode='23514'; end if;
  perform pg_advisory_xact_lock(hashtextextended('login:'||who,0));

  if j.finished_at is null then
    if not private.partner_login(who,array['customer']) or exists(select from public.merchant_staff where profile_id=who)
       or exists(select from public.drivers where profile_id=who) then raise exception 'NOT_ELIGIBLE' using errcode='23514'; end if;
    if j.kind='driver' then
      perform pg_advisory_xact_lock(hashtextextended('rider:'||j.phone,0));
      if exists(select from public.drivers x where private.partner_mobile(x.phone)=j.phone) then raise exception 'ACCOUNT_EXISTS' using errcode='23514'; end if;
      -- Someone the team said no to waits for the team.
      if exists(select from public.driver_applications a where a.phone=j.phone and a.status='rejected') then doubt:='rejected_before';
      elsif private.partner_switch('driver_papers_first') then doubt:='papers'; end if;
      insert into public.drivers(profile_id,name,phone,vehicle,plate,status,is_verified,is_active)
        values(who,d->>'name',j.phone,(d->>'vehicle')::public.vehicle_type,d->>'plate','offline',doubt is null,true) returning id into record;
      update public.driver_applications set provisioned_driver_id=record,status='approved'
        where phone=j.phone and provisioned_driver_id is null and status<>'rejected';
      update public.users set role='driver',updated_at=now() where id=who;
    else
      base:=btrim(regexp_replace(lower(d->>'shop'),'[^a-z0-9]+','-','g'),'-');
      if base='' then base:=case j.kind when 'restaurant' then 'restaurant' else j.kind end; end if;
      new_slug:=base;
      while exists(select from public.restaurants r where r.slug=new_slug) loop new_slug:=base||'-'||encode(extensions.gen_random_bytes(3),'hex'); end loop;
      -- As at the counter: a hidden draft first, then waiting.
      insert into public.restaurants(slug,name,cover_image,zone,geo,phone,address,vertical_id,merchant_type,is_active,is_open,onboarding_status,commission_pct)
        values(new_slug,d->>'shop','',(d->>'area')::public.zone_type,
          case when d->>'lat' is not null then public.st_setsrid(public.st_makepoint((d->>'lng')::float8,(d->>'lat')::float8),4326)::public.geography end,
          j.phone,d->>'address',case j.kind when 'restaurant' then 'food' else j.kind end,'third_party',false,false,'draft',15) returning id into record;
      update public.restaurants set onboarding_status='submitted',updated_at=now() where id=record;
      insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values(who,record,'owner');
      update public.users set role='merchant_staff',updated_at=now() where id=who;
      if j.kind='restaurant' then insert into private.self_opening(restaurant_id) values(record) on conflict do nothing;
      else doubt:='shop_review'; end if;
    end if;
    update private.partner_joins set profile_id=who,record_id=record,finished_at=clock_timestamp(),waits_for_team=doubt where id=j.id;
    perform private.feed(case j.kind when 'driver' then case when doubt is null then '🛵 A driver signed up and can start. Papers not seen yet' else '🛵 A driver signed up and waits for you' end
      else '🍽️ '||private.feed_shop(record)||' signed up from the Join page' end,'/partners/',true);
  else
    who:=j.profile_id; record:=j.record_id; doubt:=j.waits_for_team;
    if not private.login_belongs(link_kind,record,who) then raise exception 'NOT_ELIGIBLE' using errcode='23514'; end if;
  end if;

  proof:=private.sha256_hex(token);
  update private.login_links l set ended_at=clock_timestamp(),salt=null where l.profile_id=who and l.ended_at is null;
  perform private.set_login_password(who,private.readable_password(extensions.hmac(convert_to(proof,'UTF8'),link_salt,'sha256')));
  insert into private.login_links(profile_id,kind,record_id,token_hash,salt,created_by)
    values(who,link_kind,record,private.sha256_hex(proof),link_salt,p_asker);
  return query select link_kind,token,doubt is not null;
end $$;

-- One page for the team -----------------------------------------------------------
create function public.admin_partner_board() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  return jsonb_build_object(
    'switches',jsonb_build_object('partners_open_themselves',private.partner_switch('partners_open_themselves'),
      'driver_papers_first',private.partner_switch('driver_papers_first'),'cook_papers_first',private.partner_switch('cook_papers_first')),
    'shops',(select coalesce(jsonb_agg(to_jsonb(x) order by x.since desc),'[]') from (
      select r.id,r.name,r.vertical_id as service,r.zone as area,r.phone,r.is_active as visible,r.is_open as open,r.created_at as since,
        private.opening_missing(r) as missing,
        r.vertical_id='food' and s.restaurant_id is not null and s.stopped_at is null
          and private.partner_switch('partners_open_themselves') as opens_itself,coalesce(s.held,'{}') as held,
        s.ready_since,s.opened_at,s.stopped_why,private.papers_seen_at('restaurant',r.id) as papers_seen_at,
        private.partner_documents_ready(r.id,'restaurant') as papers_checked,
        (select count(*) from private.menu_files f where f.restaurant_id=r.id and f.used_at is null) as menu_files,
        exists(select from public.merchant_staff m join auth.users a on a.id=m.profile_id where m.restaurant_id=r.id and a.last_sign_in_at is not null) as signed_in
      from public.restaurants r left join private.self_opening s on s.restaurant_id=r.id
      where (r.onboarding_status='submitted' or s.opened_at is not null and s.opened_at>now()-interval '60 days')
        and r.merchant_type='third_party' and not private.is_removed('restaurant',r.id)
        and not exists(select from private.sample_shops y where y.restaurant_id=r.id)
      order by r.created_at desc limit 200) x),
    'drivers',(select coalesce(jsonb_agg(to_jsonb(x) order by x.since desc),'[]') from (
      select d.id,d.name,d.phone,d.vehicle,d.plate,d.is_active as active,d.is_verified as approved,private.driver_can_work(d.profile_id) as can_work,d.created_at as since,
        private.partner_documents_ready(d.id,'driver') as papers_checked,private.papers_seen_at('driver',d.id) as papers_seen_at,
        private.driver_paper_refused(d.id) as paper_refused,
        exists(select from public.kyc_documents k where k.subject_type::text='driver' and k.subject_id=d.id and k.status::text='pending') as papers_waiting,
        exists(select from public.driver_applications a where a.phone=private.partner_mobile(d.phone) and a.status='rejected') as rejected_before,
        exists(select from auth.users a where a.id=d.profile_id and a.last_sign_in_at is not null) as signed_in
      from public.drivers d where not private.is_removed('driver',d.id) order by d.created_at desc limit 200) x),
    'cooks_waiting',(select count(*) from private.kitchen_providers where status='pending'),
    'claims_waiting',(select count(*) from public.restaurant_claims where status='pending'),
    'applications_waiting',(select count(*) from public.driver_applications where status in ('new','contacted','needs_info')),
    'calls_waiting',(select count(*) from private.partner_inquiries where status='new'),
    'unfinished',(select coalesce(jsonb_agg(jsonb_build_object('kind',j.kind,'name',j.details->>'name','shop',j.details->>'shop','phone',j.phone,'since',j.created_at) order by j.created_at desc),'[]')
      from private.partner_joins j where j.finished_at is null and j.created_at<now()-interval '10 minutes'));
end $$;

revoke all on function private.partner_switch(text),private.papers_about(text,uuid),private.papers_seen_at(text,uuid),private.driver_paper_refused(uuid),
  private.driver_papers_ok(uuid),private.opening_by_itself(uuid),private.plain_name(text),private.opening_missing(public.restaurants),
  private.opening_doubts(public.restaurants),private.opening_checklist(public.restaurants),public.partner_rules(),private.note_new_listing(),private.stop_self_opening(),private.open_ready_restaurants(),
  public.admin_set_partner_switch(text,boolean),public.admin_record_papers_seen(text,uuid,text),public.admin_hide_partner(uuid),
  public.admin_partner_board(),public.partner_join_begin(uuid,text,jsonb),public.partner_join_finish(uuid,uuid) from public,anon,authenticated;
grant execute on function public.admin_set_partner_switch(text,boolean),public.admin_record_papers_seen(text,uuid,text),
  public.admin_hide_partner(uuid),public.admin_partner_board() to authenticated;
grant execute on function public.partner_rules() to anon,authenticated;
grant execute on function public.partner_join_begin(uuid,text,jsonb),public.partner_join_finish(uuid,uuid) to service_role;

select cron.schedule('sharmeats-open-ready-restaurants','*/5 * * * *','select private.open_ready_restaurants();');
notify pgrst,'reload schema';
