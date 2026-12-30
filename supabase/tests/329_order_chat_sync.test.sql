-- Made-up people and orders in an empty database. Everything is rolled back.
\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
grant usage on schema auth to anon, authenticated;
create type public.app_role as enum ('customer','driver','merchant_staff','dispatcher','admin');
create type public.order_status_type as enum ('placed','accepted','preparing','ready','picked_up','out_for_delivery','delivered','cancelled','rejected');
create table public.users(id uuid primary key, role public.app_role default 'customer');
create table public.drivers(id uuid primary key, profile_id uuid);
create table public.merchant_staff(restaurant_id uuid, profile_id uuid);
create table public.orders(id uuid primary key, user_id uuid, restaurant_id uuid, assigned_driver_id uuid,
  short_code text, status public.order_status_type not null default 'preparing');
create function public.auth_role() returns public.app_role language sql stable security definer as 'select role from public.users where id=auth.uid()';
create function public.is_merchant_staff(p uuid) returns boolean language sql stable security definer as
  'select exists(select from public.merchant_staff where profile_id=auth.uid() and restaurant_id=p)';
create publication supabase_realtime;
\ir ../migrations/067_order_messaging.sql

create function pg_temp.person(p uuid) returns void language sql as $$select set_config('test.uid',p::text,true)$$;
create function pg_temp.unread(p uuid) returns int language sql as $$select pg_temp.person(p); select public.my_unread_message_count()$$;
create function pg_temp.reads(p uuid, o uuid) returns void language sql as $$select pg_temp.person(p); select public.mark_order_thread_read(o)$$;
create function pg_temp.fails(p_sql text, p_error text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm = p_error then return; end if;
    raise exception 'Expected %, got %', p_error, sqlerrm;
  end;
  raise exception 'Expected % from %', p_error, p_sql;
end $$;

create temp table ids as select gen_random_uuid() buyer, gen_random_uuid() cook, gen_random_uuid() cook2, gen_random_uuid() rider,
  gen_random_uuid() rider2, gen_random_uuid() boss, gen_random_uuid() stranger, gen_random_uuid() other_cook,
  gen_random_uuid() venue, gen_random_uuid() venue2, gen_random_uuid() d1, gen_random_uuid() d2,
  gen_random_uuid() ord, gen_random_uuid() old, gen_random_uuid() foreign_ord;
insert into public.users select unnest(array[buyer,cook,cook2,rider,rider2,stranger,other_cook]),'customer' from ids;
insert into public.users select boss,'admin' from ids;
insert into public.drivers select d1,rider from ids union all select d2,rider2 from ids;
insert into public.merchant_staff select venue,cook from ids union all select venue,cook2 from ids union all select venue2,other_cook from ids;
insert into public.orders select ord,buyer,venue,d1,'A1','preparing'::public.order_status_type from ids
  union all select old,buyer,venue,null,'A2','cancelled' from ids
  union all select foreign_ord,stranger,venue2,null,'B1','preparing' from ids;
-- A message read before this change stays read for both the kitchen and the customer.
insert into public.order_messages(order_id,sender_id,sender_role,body,read_at) select ord,buyer,'customer','Earlier',now() from ids;

\ir ../migrations/329_order_chat_sync.sql

do $$
declare i ids; a public.order_messages; b public.order_messages; key uuid := gen_random_uuid(); t record;
begin
  select * into i from ids;
  assert pg_temp.unread(i.cook)=0 and pg_temp.unread(i.buyer)=0, 'old reads carry over';

  -- Installed apps send two arguments.
  perform pg_temp.person(i.buyer);
  a := public.send_order_message(p_order_id=>i.ord, p_body=>'  بدون بصل 🧅  ');
  assert a.body='بدون بصل 🧅' and a.sender_role='customer' and a.client_id is null;

  -- The rider opening the chat does not clear it for the kitchen.
  assert pg_temp.unread(i.rider)=2, 'the rider had not read either';
  perform pg_temp.reads(i.rider,i.ord);
  assert pg_temp.unread(i.rider)=0;
  assert pg_temp.unread(i.cook)=1 and pg_temp.unread(i.cook2)=1, 'the kitchen has still not read it';
  assert pg_temp.unread(i.buyer)=0;

  -- One cook reading or answering settles it for the whole kitchen.
  perform pg_temp.reads(i.cook,i.ord);
  perform pg_temp.reads(i.cook,i.ord);
  assert pg_temp.unread(i.cook)=0 and pg_temp.unread(i.cook2)=0;
  perform public.send_order_message(i.ord,'OK');
  assert pg_temp.unread(i.cook2)=0, 'a colleague''s answer is not a new message for the kitchen';
  assert pg_temp.unread(i.buyer)=1 and pg_temp.unread(i.rider)=1;

  -- A new rider starts with their own unread messages, and the old one loses the chat.
  update public.orders set assigned_driver_id=i.d2 where id=i.ord;
  assert pg_temp.unread(i.rider)=0 and pg_temp.unread(i.rider2)=3;
  perform pg_temp.person(i.rider);
  perform pg_temp.fails(format('select public.send_order_message(%L,''x'')',i.ord),'NOT_AUTHORIZED');

  -- Repeating a send returns the first message. A plain repeat is two messages.
  perform pg_temp.person(i.buyer);
  a := public.send_order_message(i.ord,'Call me',key);
  b := public.send_order_message(i.ord,'Call me ',key);
  assert a.id=b.id and (select count(*)=1 from public.order_messages where body='Call me');
  perform pg_temp.fails(format('select public.send_order_message(%L,''Other text'',%L)',i.ord,key),'MESSAGE_ID_REUSED');
  perform pg_temp.fails(format('select public.send_order_message(%L,''Call me'',%L)',i.old,key),'MESSAGE_ID_REUSED');
  a := public.send_order_message(i.ord,'Same'); b := public.send_order_message(i.ord,'Same');
  assert a.id<>b.id;
  -- Another person may happen to use the same id.
  perform pg_temp.person(i.cook);
  a := public.send_order_message(i.ord,'Mine',key);
  assert a.sender_role='merchant_staff' and a.body='Mine';

  -- The kitchen list: counts only, live orders first by last message.
  perform pg_temp.person(i.buyer); perform public.send_order_message(i.old,'Late');
  perform pg_temp.person(i.cook2);
  assert (select count(*)=2 and bool_and(restaurant_id=i.venue) from public.merchant_order_threads());
  select * into strict t from public.merchant_order_threads() where order_id=i.ord;
  assert t.unread=3 and t.short_code='A1' and t.order_status='preparing', format('unread %s',t.unread);
  assert (select unread=1 from public.merchant_order_threads() where order_id=i.old);
  assert pg_temp.unread(i.cook)=4;
  update public.order_messages set created_at=now()-interval '25 hours' where order_id=i.old;
  assert pg_temp.unread(i.cook)=3, 'a finished order stops counting after a day';
  assert (select count(*)=1 from public.merchant_order_threads());

  -- Nobody else sees or changes anything. The team's own badge ignores other people's chats.
  assert pg_temp.unread(i.stranger)=0 and pg_temp.unread(i.other_cook)=0 and pg_temp.unread(i.boss)=0;
  perform pg_temp.person(i.other_cook);
  assert (select count(*)=0 from public.merchant_order_threads());
  perform pg_temp.fails(format('select public.mark_order_thread_read(%L)',i.ord),'NOT_AUTHORIZED');
  perform pg_temp.person(i.buyer);
  assert (select count(*)=0 from public.merchant_order_threads());
  perform set_config('test.uid','',true);
  perform pg_temp.fails(format('select public.send_order_message(%L,''x'')',i.ord),'AUTH_REQUIRED');

  -- An owner who orders from their own place can clear both sides.
  perform pg_temp.reads(i.cook,i.ord);
  insert into public.merchant_staff values(i.venue,i.buyer);
  perform pg_temp.person(i.rider2); perform public.send_order_message(i.ord,'Here');
  perform pg_temp.reads(i.buyer,i.ord);
  assert pg_temp.unread(i.buyer)=0 and pg_temp.unread(i.cook)=0;

  delete from public.order_messages where order_id=i.ord;
  assert not exists(select from private.order_message_reads r left join public.order_messages m on m.id=r.message_id where m.id is null);
  assert (select count(*)=1 from pg_proc where proname='send_order_message');
  assert not has_function_privilege('anon','public.send_order_message(uuid,text,uuid)','execute')
    and not has_function_privilege('anon','public.merchant_order_threads()','execute')
    and has_function_privilege('authenticated','public.send_order_message(uuid,text,uuid)','execute')
    and not has_schema_privilege('authenticated','private','usage')
    and not has_table_privilege('authenticated','private.order_message_reads','select');
end $$;
\ir ../../scripts/rollback-329-order-chat-sync.sql
do $$ begin
  assert to_regclass('private.order_message_reads') is null and to_regprocedure('public.send_order_message(uuid,text)') is not null;
  assert (select count(*)=1 from pg_proc where proname='send_order_message');
end $$;
rollback;
