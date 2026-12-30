\set ON_ERROR_STOP on
-- Reuse the real 151/184/232 support pipeline with the 311 alerts on top.
\ir 232_order_support_reports.test.sql
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_namespace where nspname='private') then create schema private; end if;
end $$;
create table auth.users(id uuid primary key, email text, is_anonymous boolean default false, phone_confirmed_at timestamptz,
  email_confirmed_at timestamptz, created_at timestamptz default now());
alter table public.users add column role text default 'customer', add column display_name text;
alter table public.orders add column restaurant_name text, add column status text default 'placed', add column payment_method text default 'cash_on_delivery',
  add column payment_status text default 'pending', add column assigned_driver_id uuid, add column rating_food int, add column rating_delivery int,
  add column scheduled_for timestamptz, add column placed_at timestamptz default now(), add column total_egp int default 100;
alter table public.restaurants add column onboarding_status text default 'draft', add column is_active boolean default false, add column is_open boolean default true,
  add column phone text, add column busy_until timestamptz;
create table public.menu_items(id uuid primary key default gen_random_uuid(), restaurant_id uuid, name text, price_egp int, is_available boolean default true,
  restock_at timestamptz, sort_order int);
create table public.drivers(id uuid primary key default gen_random_uuid(), name text, phone text, vehicle text, plate text, photo text, photo_url text, home_zone text,
  payout_method text, payout_wallet text, payout_iban text, payout_holder text, payout_bank_name text, status text default 'offline', is_verified boolean default false,
  is_active boolean default false, current_geo text, last_ping_at timestamptz);
create table private.merchant_payout_change_events(id bigint generated always as identity, restaurant_id uuid, new_iban text);
create table private.kitchen_bookings(id uuid primary key default gen_random_uuid(), kind text, status text, total_egp numeric, address text);
create table public.order_messages(id uuid primary key default gen_random_uuid(), order_id uuid, sender_role text, body text);
create table public.zones(id int primary key, name text);
create table public.restaurant_claims(id uuid primary key default gen_random_uuid(), restaurant_id uuid, status text default 'pending');
create table public.driver_applications(id uuid primary key default gen_random_uuid(), full_name text, phone text, status text default 'new', provisioned_driver_id uuid);
create table public.kyc_documents(id uuid primary key default gen_random_uuid(), subject_type text, subject_id uuid,
  doc_type text, status text not null default 'pending', created_at timestamptz not null default clock_timestamp());
create table public.fx_rates(id uuid primary key default gen_random_uuid(), quote_currency text, status text, stale_after timestamptz);
create table public.ops_alert_deliveries(id bigint generated always as identity, alert_text text, ok boolean, created_at timestamptz default now());
create or replace function public.ops_alert(text) returns void language sql set search_path=public as $$ insert into ops_alert_deliveries(alert_text) values($1) $$;
insert into public.platform_settings values('ops_daily_digest_enabled','true') on conflict (key) do update set value='true';
-- One real customer, one of our own, one restaurant login, one guest, one unconfirmed.
insert into auth.users(id,email,phone_confirmed_at,is_anonymous) values
 ('00000000-0000-4000-8000-0000000000c1',null,now(),false),('00000000-0000-4000-8000-0000000000c2','qa@sharmeats.test',now(),false),
 ('00000000-0000-4000-8000-0000000000c3',null,now(),false),('00000000-0000-4000-8000-0000000000c4',null,null,true),
 ('00000000-0000-4000-8000-0000000000c5',null,null,false);
insert into public.users(id,role) select id, case when id::text like '%c3' then 'merchant_staff' else 'customer' end from auth.users;
\ir ../migrations/311_team_alerts.sql
delete from private.support_waiting;
\ir ../migrations/315_telegram_full_feed.sql

create function pg_temp.lines(p text) returns bigint language sql as $$ select coalesce(sum(hits),0) from private.activity_feed where line like p $$;
do $$
declare
  shop uuid := gen_random_uuid(); o uuid := gen_random_uuid(); rider uuid := gen_random_uuid(); app uuid; n int; txt text;
  cust uuid := '00000000-0000-4000-8000-0000000000c1';
begin
  assert not has_table_privilege('authenticated','private.activity_feed','select,insert,update,delete');
  assert not has_table_privilege('anon','private.known_accounts','select,insert,update,delete');
  assert not has_function_privilege('authenticated','private.feed(text,text,boolean)','execute');
  assert not has_function_privilege('anon','private.flush_activity_feed()','execute');
  assert not has_function_privilege('authenticated','public.ops_daily_digest()','execute');
  assert (select count(*) from private.activity_feed)=0, 'installing says nothing';

  -- Nobody new yet: the existing accounts are known already.
  perform private.flush_activity_feed();
  assert (select count(*) from public.ops_alert_deliveries)=0;
  assert private.users_line()='1 customers signed up, 1 guests', private.users_line();

  -- Restaurant: one line for an import, no private values, urgent ones apart.
  insert into public.restaurants(id,name) values(shop,'Tejano''s <b>');
  assert pg_temp.lines('%Restaurant added: Tejano''s b')=1;
  insert into public.menu_items(restaurant_id,name,price_egp) select shop,'Dish '||g,g from generate_series(1,69) g;
  assert (select count(*) from private.activity_feed where line like '%dish added')=1 and pg_temp.lines('%dish added')=69;
  update public.menu_items set is_available=false where price_egp=1;
  update public.menu_items set sort_order=5 where price_egp=2;
  update public.menu_items set price_egp=500 where price_egp=3;
  assert pg_temp.lines('%sold out')=1 and pg_temp.lines('%dish edited')=0 and pg_temp.lines('%price changed')=1;
  update public.restaurants set phone='01012345678', onboarding_status='submitted' where id=shop;
  assert pg_temp.lines('%: changed phone')=1 and pg_temp.lines('%application submitted')=1;
  update public.restaurants set commission_pct=12 where id=shop;
  assert exists(select from private.activity_feed where line like '%changed commission' and urgent);
  insert into private.merchant_payout_change_events(restaurant_id,new_iban) values(shop,'EG380019000500000000263180002');
  assert exists(select from private.activity_feed where line like '%payout details%' and not urgent);
  update public.restaurants set is_active=true where id=shop;
  insert into private.merchant_payout_change_events(restaurant_id,new_iban) values(shop,'EG380019000500000000263180002');
  assert exists(select from private.activity_feed where line like '%payout details%' and urgent), 'a live restaurant is urgent';

  -- Orders, every step. A location ping from a rider says nothing.
  insert into public.orders(id,user_id,short_code,restaurant_name) values(o,cust,'SE123','Tejano''s');
  assert pg_temp.lines('%SE123%')=0, 'a new cash order has its own alert';
  foreach txt in array array['accepted','preparing','ready','out_for_delivery','delivered'] loop update public.orders set status=txt where id=o; end loop;
  update public.orders set assigned_driver_id=rider where id=o; update public.orders set rating_food=1 where id=o;
  assert pg_temp.lines('%SE123%')=7, pg_temp.lines('%SE123%')::text;
  assert exists(select from private.activity_feed where line like '%rated food 1/5' and urgent);
  insert into public.order_messages(order_id,sender_role,body) values(o,'driver','My number is 01099999999');
  assert pg_temp.lines('%new chat message from the rider')=1;
  insert into public.drivers(id,name,phone) values(rider,'Secret Rider','01099999999');
  update public.drivers set status='online' where id=rider;
  n := (select count(*) from private.activity_feed);
  update public.drivers set current_geo='x', last_ping_at=now() where id=rider;
  update public.drivers set status='on_job' where id=rider;
  assert n=(select count(*) from private.activity_feed);
  assert pg_temp.lines('%came online (1 online now)')=1;

  -- Riders, documents, claims, chefs, settings, setup tables.
  insert into public.driver_applications(full_name,phone) values('Secret Name','01099999999') returning id into app;
  update public.driver_applications set status='approved' where id=app;
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('driver',rider,'national_id');
  update public.kyc_documents set status='rejected';
  insert into public.restaurant_claims(restaurant_id) values(shop); update public.restaurant_claims set status='approved';
  insert into private.kitchen_bookings(kind,status,total_egp,address) values('chef','requested',1500,'Secret street');
  update private.kitchen_bookings set status='confirmed';
  insert into public.platform_settings values('some_secret_url','"https://secret.example/token"'),('sweep_last_run','1');
  insert into public.zones values(1,'Naama');
  assert pg_temp.lines('%Rider application: accepted%')=1 and pg_temp.lines('%Document rejected for a rider')=1 and pg_temp.lines('%Claim for%approved')=1;
  assert pg_temp.lines('%Private chef booking requested (EGP 1500)')=1 and pg_temp.lines('%booking confirmed%')=1;
  assert pg_temp.lines('%Setting changed: some secret url')=1 and pg_temp.lines('%last run%')=0 and pg_temp.lines('%Changed: delivery zones')=1;

  -- Support: the first message is one urgent line, later ones are updates.
  insert into public.support_messages(user_id,body) values(cust,'Private words');
  assert (select count(*) from private.activity_feed where urgent and page='/support/')=1 and pg_temp.lines('%wrote again%')=0;
  insert into public.support_messages(user_id,body) values(cust,'More private words');
  insert into public.support_messages(user_id,from_support,body) values(cust,true,'Answer');
  assert pg_temp.lines('%wrote again%')=1 and pg_temp.lines('%team replied%')=1;

  -- Nothing private in any line.
  assert not exists(select from private.activity_feed where line ~* 'secret (rider|name|street)|private words|0109|0101|EG38|token|naama|<');

  -- Sending: urgent first, one message each, links, nothing twice.
  delete from public.ops_alert_deliveries;
  assert private.flush_activity_feed()=2;
  assert (select count(*) from public.ops_alert_deliveries where alert_text like '🔴 Check now%')=1;
  select alert_text into txt from public.ops_alert_deliveries where alert_text like 'ℹ️ Updates%';
  assert txt like '%dish added ×69%' and txt like '%admin.sharmeats.online/menu/%', txt;
  assert length(txt)<3600 and not exists(select from private.activity_feed where sent_at is null);
  assert private.flush_activity_feed()=0;

  -- A flood is never dropped: it continues in the next messages.
  delete from public.ops_alert_deliveries;
  for i in 1..200 loop perform private.feed('Flood line number '||i||' with some more words in it','/'); end loop;
  n := 0; while exists(select from private.activity_feed where sent_at is null) loop perform private.flush_activity_feed(); n := n+1; assert n<10; end loop;
  assert n>1 and (select sum((length(alert_text)-length(replace(alert_text,'Flood line','')))/10) from public.ops_alert_deliveries)=200;
  assert (select max(length(alert_text)) from public.ops_alert_deliveries)<3600;

  -- Telegram refused it: sent again, three tries in all.
  perform private.feed('Refused once'); delete from public.ops_alert_deliveries;
  for i in 1..5 loop perform private.flush_activity_feed(); update public.ops_alert_deliveries set ok=false; end loop;
  assert (select count(*) from public.ops_alert_deliveries where alert_text like '%Refused once%')=3;
  delete from public.ops_alert_deliveries;

  -- Users count: a guest who signs up counts once; ours never does.
  update auth.users set is_anonymous=false, phone_confirmed_at=now() where id::text like '%c4';
  insert into auth.users(id,email,email_confirmed_at) values('00000000-0000-4000-8000-0000000000c6','x@sharmeats.online',now());
  insert into public.users(id) values('00000000-0000-4000-8000-0000000000c6');
  perform private.flush_activity_feed(); perform private.flush_activity_feed();
  assert (select count(*) from public.ops_alert_deliveries where alert_text like '%New customer signed up. Now 2 customers signed up, 0 guests%')=1;
  assert (select count(*) from public.ops_alert_deliveries)=1;
  perform public.ops_daily_digest();
  assert exists(select from public.ops_alert_deliveries where alert_text like '📊%Customers: 2 (+1 since the last summary)%Guests without an account: 0 (+0)'),
    (select string_agg(alert_text,'|') from public.ops_alert_deliveries);
  delete from auth.users where id::text like '%c4'; perform private.flush_activity_feed();
  assert exists(select from public.ops_alert_deliveries where alert_text like '%A customer deleted their account. Now 1 customers%');

  -- The off switch, and a broken feed never blocks the action.
  update public.platform_settings set value='false' where key='telegram_full_feed';
  n := (select count(*) from private.activity_feed);
  update public.orders set status='placed' where id=o;
  assert n=(select count(*) from private.activity_feed);
  drop table private.activity_feed cascade;
  delete from public.platform_settings where key='telegram_full_feed';
  update public.orders set status='accepted' where id=o;
  insert into public.support_messages(user_id,body) values(cust,'Saved anyway');
  insert into public.driver_applications(full_name) values('Saved');
  assert (select status from public.orders where id=o)='accepted' and exists(select from public.support_messages where body='Saved anyway');
end $$;
\echo Telegram feed: every action once, nothing private, nothing dropped, users counted, actions never blocked.
rollback;
