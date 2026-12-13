\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema cron;
create function cron.schedule(text,text,text) returns void language sql as $$select$$;
create table public.platform_settings(key text primary key, value jsonb);
create table public.restaurants(id uuid primary key default gen_random_uuid(), name text, phone text);
create table public.orders(
  id uuid primary key default gen_random_uuid(), short_code text not null unique,
  restaurant_id uuid not null references public.restaurants(id), restaurant_name text not null,
  total_egp int not null, status text not null default 'placed',
  placed_at timestamptz not null default now(), scheduled_for timestamptz);
-- ops_alert stand-in: record what would go to Telegram.
create table public.sent(text text);
create function public.ops_alert(p_text text) returns void language sql as
  $$insert into public.sent values (p_text)$$;
insert into public.platform_settings values ('ops_notify_orders', 'true');

\ir ../migrations/274_kitchen_unaccepted_nudge.sql

do $$
declare
  r1 uuid; r2 uuid; n int; msg text;
begin
  if (select value from public.platform_settings where key = 'kitchen_nudge_minutes') <> '2'::jsonb then
    raise exception 'default nudge minutes not 2';
  end if;

  insert into public.restaurants(name, phone) values ('El Fanar', '+20 100 000 0000') returning id into r1;
  insert into public.restaurants(name, phone) values ('No Phone', null) returning id into r2;

  insert into public.orders(short_code, restaurant_id, restaurant_name, total_egp, placed_at) values
    ('LATE1', r1, 'El <b>Fanar</b>', 450, now() - interval '3 minutes'),        -- nudge
    ('FRESH', r1, 'El Fanar', 100, now() - interval '1 minute'),                -- too new
    ('OLD90', r1, 'El Fanar', 100, now() - interval '90 minutes'),              -- too old
    ('NOPH1', r2, 'No Phone', 200, now() - interval '5 minutes');               -- nudge, no phone
  insert into public.orders(short_code, restaurant_id, restaurant_name, total_egp, status, placed_at) values
    ('ACCPT', r1, 'El Fanar', 100, 'accepted', now() - interval '5 minutes');   -- accepted
  insert into public.orders(short_code, restaurant_id, restaurant_name, total_egp, placed_at, scheduled_for) values
    ('SCHED', r1, 'El Fanar', 100, now() - interval '30 minutes', now() + interval '20 minutes'); -- not due

  n := private.kitchen_nudge_unaccepted();
  if n <> 2 then raise exception 'expected 2 nudges, got %', n; end if;
  select text into msg from public.sent where text like '%LATE1%';
  if msg is null then raise exception 'LATE1 not nudged'; end if;
  if msg like '%<%' or msg like '%>%' then raise exception 'markup not stripped: %', msg; end if;
  if msg not like '%#LATE1 El bFanar/b has not accepted%' then
    raise exception 'name missing: %', msg;
  end if;
  if msg not like '%call +20 100 000 0000%' then raise exception 'phone missing: %', msg; end if;
  if msg not like '%after 3 min%' then raise exception 'wait missing: %', msg; end if;
  if not exists (select 1 from public.sent where text like '%NOPH1%no phone on file%') then
    raise exception 'no-phone line wrong';
  end if;
  if exists (select 1 from public.sent where text ~ 'FRESH|OLD90|ACCPT|SCHED') then
    raise exception 'nudged an order it should not';
  end if;

  -- Once per order.
  n := private.kitchen_nudge_unaccepted();
  if n <> 0 then raise exception 'repeated nudge: %', n; end if;

  -- Muted by the order-feed switch and by minutes = 0.
  insert into public.orders(short_code, restaurant_id, restaurant_name, total_egp, placed_at)
    values ('MUTED', r1, 'El Fanar', 100, now() - interval '4 minutes');
  update public.platform_settings set value = 'false' where key = 'ops_notify_orders';
  if private.kitchen_nudge_unaccepted() <> 0 then raise exception 'sent while feed muted'; end if;
  update public.platform_settings set value = 'true' where key = 'ops_notify_orders';
  update public.platform_settings set value = '0' where key = 'kitchen_nudge_minutes';
  if private.kitchen_nudge_unaccepted() <> 0 then raise exception 'sent while nudge off'; end if;
  update public.platform_settings set value = '2' where key = 'kitchen_nudge_minutes';
  if private.kitchen_nudge_unaccepted() <> 1 then raise exception 'unmuted order not nudged'; end if;

  -- Clients cannot run it or read the log.
  if has_function_privilege('anon', 'private.kitchen_nudge_unaccepted()', 'execute')
     or has_function_privilege('authenticated', 'private.kitchen_nudge_unaccepted()', 'execute') then
    raise exception 'clients can execute the nudge';
  end if;
  if has_table_privilege('authenticated', 'private.kitchen_nudges', 'select')
     or has_table_privilege('anon', 'private.kitchen_nudges', 'select') then
    raise exception 'clients can read kitchen_nudges';
  end if;
end $$;

rollback;
