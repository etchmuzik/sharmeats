-- Used exclusively against the disposable loopback Supabase stack. The calling
-- test creates its own Auth accounts. No live account or menu is required.
\set ON_ERROR_STOP on
begin;
select exists (select from public.restaurants where id='e2e00000-0000-4000-8000-000000000010'
  and slug='fixture-restaurant') as staging_fixture_present \gset
\if :staging_fixture_present
\else
  \echo 'Expected the disposable staging fixture restaurant'
  rollback;
  \quit 1
\endif
update public.users set role='merchant_staff' where id=:'cook';
update public.users set role='driver' where id in (:'driver_a',:'driver_b',:'pickup_driver_ar',:'pickup_driver_en');
update public.users set role='dispatcher' where id=:'ops';
update public.users set role='admin',display_name='Support fixture' where id=:'support_admin';
-- The signed browser dispatcher still needs a verified MFA session. These are
-- the two dispatcher preset capabilities from migration 228, on loopback only.
insert into private.platform_operator_capabilities(user_id,capability,granted_by,reason)
  values (:'ops','view_orders',:'support_admin','Disposable dashboard dispatcher'),
         (:'ops','dispatch_orders',:'support_admin','Disposable dashboard dispatcher');
update public.users set display_name='Support AR fixture' where id=:'customer_ar';
update public.users set display_name='Support EN fixture' where id=:'customer_en';
-- The customer and dashboard journeys below exercise enabled scheduled ordering.
update public.platform_settings set value='true'::jsonb where key='scheduled_orders_enabled';

insert into public.support_messages(user_id,author_id,body) select id,id,'General fixture ' || display_name
  from public.users where id in (:'customer_ar',:'customer_en');
-- The two returning app customers exercise the full multi-day account journey.
-- A separate freshly registered buyer exercises the unchanged first-day COD cap.
update public.users set created_at=now()-interval '7 days' where id in (:'customer_ar',:'customer_en');
update public.users set locale='ar' where id=:'customer_ar';
update public.users set locale='en' where id=:'customer_en';
-- Only the disposable staging ledger may preload this already-open kitchen.
-- The access-exclusive lock and scoped trigger change end with this transaction.
-- Enrollment, refusal and explicit-opening checks run in 295_partner_verification.test.sql.
do $$ begin
  if to_regclass('private.local_staging_migrations') is null then
    raise exception 'This fixture requires the disposable local staging ledger';
  end if;
end $$;
alter table public.restaurants disable trigger partner_publication_guard;
insert into public.restaurants(id,slug,name,cover_image,zone,vertical_id,fulfillment_type,accepts_cash,min_order_egp,is_open,is_open_24h,is_active,geo)
  values ('e2e10000-0000-4000-8000-000000000001','qa-order-handoff','Handoff Kitchen','','naama','food','platform',true,50,true,true,true,
    st_setsrid(st_makepoint(34.3305,27.9107),4326)::geography);
alter table public.restaurants enable trigger partner_publication_guard;

update public.restaurants set accepts_card=true where slug='qa-order-handoff';
insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values(:'cook','e2e10000-0000-4000-8000-000000000001','manager');
insert into public.menu_sections(id,restaurant_id,name) values('e2e10000-0000-4000-8000-000000000010','e2e10000-0000-4000-8000-000000000001','Meals');
insert into public.menu_items(id,restaurant_id,section_id,name,price_egp) values
  ('e2e10000-0000-4000-8000-000000000002','e2e10000-0000-4000-8000-000000000001','e2e10000-0000-4000-8000-000000000010','Handoff meal',100),
  ('e2e10000-0000-4000-8000-000000000021','e2e10000-0000-4000-8000-000000000001','e2e10000-0000-4000-8000-000000000010','Plain falafel',100),
  ('e2e10000-0000-4000-8000-000000000022','e2e10000-0000-4000-8000-000000000001','e2e10000-0000-4000-8000-000000000010','Plain foul',100),
  ('e2e10000-0000-4000-8000-000000000023','e2e10000-0000-4000-8000-000000000001','e2e10000-0000-4000-8000-000000000010','Mixed grill',160);
insert into public.modifiers(id,item_id,name,style,required,min_select,max_select,sort_order) values
  ('e2e10000-0000-4000-8000-000000000011','e2e10000-0000-4000-8000-000000000002','Size','size',true,1,1,0),
  ('e2e10000-0000-4000-8000-000000000012','e2e10000-0000-4000-8000-000000000002','Extras','addons',false,0,1,1),
  ('e2e10000-0000-4000-8000-000000000013','e2e10000-0000-4000-8000-000000000002','Ingredients','ingredients',false,0,1,2);
insert into public.modifier_options(id,modifier_id,name,price_delta_egp,is_default) values
  ('e2e10000-0000-4000-8000-000000000003','e2e10000-0000-4000-8000-000000000011','Large',20,false),
  ('e2e10000-0000-4000-8000-000000000004','e2e10000-0000-4000-8000-000000000012','Cheese',15,false),
  ('e2e10000-0000-4000-8000-000000000005','e2e10000-0000-4000-8000-000000000013','Onion',0,true);
update public.modifier_options set max_quantity=3 where id='e2e10000-0000-4000-8000-000000000004';
-- Stock controls have their own catalog rows. A paused timer never changes an
-- in-flight checkout or the kitchen's customer-order recovery ingredients.
insert into public.menu_items(id,restaurant_id,section_id,name,price_egp,sort_order)
  select f.id, m.restaurant_id, m.section_id, f.name, 18, 950
  from public.menu_items m cross join (values
    ('e2e10000-0000-4000-8000-000000000401'::uuid,'Timer dish EN'),
    ('e2e10000-0000-4000-8000-000000000402'::uuid,'Timer dish AR')) f(id,name)
  where m.id='e2e10000-0000-4000-8000-000000000002';
insert into public.modifiers(id,item_id,name,style) values
  ('e2e10000-0000-4000-8000-000000000411','e2e10000-0000-4000-8000-000000000401','Stock test extras','addons'),
  ('e2e10000-0000-4000-8000-000000000412','e2e10000-0000-4000-8000-000000000402','Stock test extras','addons');
insert into public.modifier_options(id,modifier_id,name,price_delta_egp) values
  ('e2e10000-0000-4000-8000-000000000421','e2e10000-0000-4000-8000-000000000411','Timer extra EN',2),
  ('e2e10000-0000-4000-8000-000000000422','e2e10000-0000-4000-8000-000000000412','Timer extra AR',2);
insert into public.addresses(id,user_id,kind,label,street_text,building,geo) values
  ('e2e10000-0000-4000-8000-000000000006',:'customer_ar','street','البيت','شارع السلام','12',st_setsrid(st_makepoint(34.3310,27.9105),4326)::geography);
insert into public.addresses(id,user_id,kind,label,hotel_id,hotel_name,room_number,handoff,geo) values
  ('e2e10000-0000-4000-8000-000000000007',:'customer_en','hotel','Hotel reception','e2e00000-0000-4000-8000-000000000002','Fixture Hotel','101','reception',st_setsrid(st_makepoint(34.3310,27.9105),4326)::geography);
-- Each additional signed scenario has its own real buyer and owned address.
-- Their orders count against the normal new-customer limits independently.
insert into public.addresses(id,user_id,kind,label,street_text,building,geo)
 select x.id,x.owner_id,'street','QA scenario address','Fixture Street','1',a.geo
 from public.addresses a cross join (values
  ('e2e10000-0000-4000-8000-000000000431'::uuid,:'kitchen_customer'::uuid),
  ('e2e10000-0000-4000-8000-000000000432'::uuid,:'schedule_customer'::uuid),
  ('e2e10000-0000-4000-8000-000000000433'::uuid,:'offer_customer'::uuid),
  ('e2e10000-0000-4000-8000-000000000434'::uuid,:'queue_customer'::uuid),
  ('e2e10000-0000-4000-8000-000000000435'::uuid,:'cap_customer'::uuid),
  ('e2e10000-0000-4000-8000-000000000436'::uuid,:'pickup_customer'::uuid)
 ) x(id,owner_id) where a.id='e2e10000-0000-4000-8000-000000000007';
insert into public.drivers(id,profile_id,name,status,is_verified,is_active,home_zone,current_geo,last_ping_at) values
  ('e2e10000-0000-4000-8000-000000000008',:'driver_a','First test rider','online',true,true,'naama',st_setsrid(st_makepoint(34.3305,27.9107),4326)::geography,now()),
  -- Closer to pickup than the two online demo riders in seed.sql.
  ('e2e10000-0000-4000-8000-000000000009',:'driver_b','Second test rider','online',true,true,'naama',st_setsrid(st_makepoint(34.3306,27.9107),4326)::geography,now());
-- These riders go online only in their own language's held-pickup scenario.
insert into public.drivers(id,profile_id,name,status,is_verified,is_active,home_zone) values
  ('e2e10000-0000-4000-8000-000000000437',:'pickup_driver_ar','Pickup decision AR','offline',true,true,'naama'),
  ('e2e10000-0000-4000-8000-000000000438',:'pickup_driver_en','Pickup decision EN','offline',true,true,'naama');
\ir ../../supabase/tests/fixture_driver_documents.sql
select pg_temp.driver_documents(id,:'support_admin') from public.users
 where id in (:'driver_a',:'driver_b',:'pickup_driver_ar',:'pickup_driver_en');
update public.zones set dispatch_mode='auto' where id='naama';
commit;
