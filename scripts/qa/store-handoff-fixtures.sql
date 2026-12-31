-- Loopback only. Run on the disposable workflow's staging ledger and nowhere else.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if current_database() <> 'postgres' or to_regclass('private.local_staging_migrations') is null
    or not exists(select from public.restaurants where id='e2e00000-0000-4000-8000-000000000010' and slug='fixture-restaurant')
    or exists(select from public.platform_settings where key='functions_base_url' and coalesce(value #>> '{}','') <> '')
  then raise exception 'Not the isolated staging fixture'; end if;
end $$;

-- This is fixture state only. No platform flags, roles or shop approvals are
-- changed outside the throwaway database. All publication triggers stay enabled.
update public.verticals set is_active=true, launch_stage='public' where id in ('grocery','pharmacy');
update public.users set role='merchant_staff' where id in (:'merchant_ar',:'merchant_en');
update public.users set role='driver' where id in (:'driver_a',:'driver_b');
update public.users set role='dispatcher' where id=:'ops';
update public.users set role='admin',display_name='Fixture reviewer' where id=:'support_admin';
update public.users set locale='ar' where id=:'customer_ar';
update public.users set locale='en' where id=:'customer_en';
insert into public.restaurants(id,slug,name,cover_image,zone,vertical_id,fulfillment_type,accepts_cash,min_order_egp,is_open,is_open_24h,is_active,onboarding_status,geo)
select x.id,x.slug,x.label,'','naama',x.vertical_id,'platform',true,50,true,true,true,'approved',
  st_setsrid(st_makepoint(34.3305,27.9107),4326)::geography
from (values
  ('e2e10000-0000-4000-8000-000000000001'::uuid,'store-qa-grocery','Fixture Grocery','grocery'),
  ('e2e10000-0000-4000-8000-000000000011'::uuid,'store-qa-pharmacy','Fixture Pharmacy','pharmacy')
) x(id,slug,label,vertical_id);
insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values
  (:'merchant_ar','e2e10000-0000-4000-8000-000000000001','manager'),
  (:'merchant_en','e2e10000-0000-4000-8000-000000000011','manager');
insert into public.menu_sections(id,restaurant_id,name) values
  ('e2e10000-0000-4000-8000-000000000003','e2e10000-0000-4000-8000-000000000001','Pantry'),
  ('e2e10000-0000-4000-8000-000000000013','e2e10000-0000-4000-8000-000000000011','Personal care');
insert into public.menu_items(id,restaurant_id,section_id,name,price_egp,requires_prescription,is_available) values
  ('e2e10000-0000-4000-8000-000000000002','e2e10000-0000-4000-8000-000000000001','e2e10000-0000-4000-8000-000000000003','Fixture rice',60,false,true),
  ('e2e10000-0000-4000-8000-000000000012','e2e10000-0000-4000-8000-000000000011','e2e10000-0000-4000-8000-000000000013','Fixture soap',45,false,true);
insert into public.addresses(id,user_id,kind,label,street_text,building,geo) values
  ('e2e10000-0000-4000-8000-000000000006',:'customer_ar','street','البيت','شارع السلام','12',st_setsrid(st_makepoint(34.3310,27.9105),4326)::geography);
insert into public.addresses(id,user_id,kind,label,hotel_id,hotel_name,room_number,handoff,geo) values
  ('e2e10000-0000-4000-8000-000000000007',:'customer_en','hotel','Hotel reception','e2e00000-0000-4000-8000-000000000002','Fixture Hotel','101','reception',st_setsrid(st_makepoint(34.3310,27.9105),4326)::geography);
insert into public.drivers(id,profile_id,name,status,is_verified,is_active,home_zone,current_geo,last_ping_at) values
  ('e2e10000-0000-4000-8000-000000000008',:'driver_a','First test rider','online',true,true,'naama',st_setsrid(st_makepoint(34.3305,27.9107),4326)::geography,now()),
  -- Closer to pickup than the two online demo riders in seed.sql.
  ('e2e10000-0000-4000-8000-000000000009',:'driver_b','Second test rider','online',true,true,'naama',st_setsrid(st_makepoint(34.3306,27.9107),4326)::geography,now());
\ir ../../supabase/tests/fixture_driver_documents.sql
select pg_temp.driver_documents(id,:'support_admin') from public.users
 where id in (:'driver_a',:'driver_b');
update public.zones set dispatch_mode='auto' where id='naama';
commit;
