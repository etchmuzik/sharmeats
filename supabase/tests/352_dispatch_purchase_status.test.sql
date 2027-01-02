\set ON_ERROR_STOP on
-- Isolated contract test. 341_independent_purchases.test.sql covers the offer trigger.
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema private;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('test.operator',true),'')::uuid
$$;
create function public.ops_can(text) returns boolean language sql stable as $$
  select $1 = 'dispatch_orders' and current_setting('test.allowed',true)::boolean
$$;
create table public.users(id uuid primary key, role text);
create table public.orders(id uuid primary key, status text);
create table private.independent_purchases(
  order_id uuid primary key, purchased_at timestamptz, receipt_ref text, cost_egp numeric
);
\ir ../migrations/352_dispatch_purchase_status.sql

do $$
declare
  operator_id uuid := gen_random_uuid();
  standard uuid := gen_random_uuid();
  ticket uuid := gen_random_uuid();
  finished uuid := gen_random_uuid();
  snapshot jsonb;
begin
  assert not has_function_privilege('anon','public.dispatch_purchase_status()','execute');
  assert has_function_privilege('authenticated','public.dispatch_purchase_status()','execute');
  assert not has_table_privilege('authenticated','private.independent_purchases','select');
  begin
    perform public.dispatch_purchase_status();
    raise exception 'Missing identity accepted';
  exception when insufficient_privilege then null;
  end;

  insert into public.users values(operator_id,'dispatcher');
  perform set_config('test.operator',operator_id::text,true);
  perform set_config('test.allowed','false',true);
  begin
    perform public.dispatch_purchase_status();
    raise exception 'Missing dispatch capability accepted';
  exception when insufficient_privilege then null;
  end;
  perform set_config('test.allowed','true',true);
  update public.users set role='customer' where id=operator_id;
  begin
    perform public.dispatch_purchase_status();
    raise exception 'Non-ops role accepted';
  exception when insufficient_privilege then null;
  end;
  update public.users set role='dispatcher' where id=operator_id;
  assert public.dispatch_purchase_status() = '{"can_open":false,"orders":{}}'::jsonb;
  insert into public.orders values(standard,'ready'),(ticket,'placed'),(finished,'cancelled');
  insert into private.independent_purchases(order_id) values(ticket),(finished);
  snapshot := jsonb_build_object('can_open',false,'orders',
    jsonb_build_object(standard,'standard',ticket,'purchase_pending'));
  assert public.dispatch_purchase_status() = snapshot;
  update public.orders set status='accepted' where id=ticket;
  assert public.dispatch_purchase_status() = snapshot;
  update private.independent_purchases set purchased_at=now(),receipt_ref='private',cost_egp=211.50 where order_id=ticket;
  assert public.dispatch_purchase_status() = snapshot;
  update public.orders set status='preparing' where id=ticket;
  snapshot := jsonb_build_object('can_open',false,'orders',
    jsonb_build_object(standard,'standard',ticket,'purchased'));
  -- Exact equality excludes private supplier data and receipt metadata.
  assert public.dispatch_purchase_status() = snapshot;
  update public.orders set status='ready' where id=ticket;
  update public.users set role='admin' where id=operator_id;
  assert public.dispatch_purchase_status() = jsonb_set(snapshot,'{can_open}','true');
end $$;
\ir ../../scripts/rollback-352-dispatch-purchase-status.sql
do $$ begin
  assert to_regprocedure('public.dispatch_purchase_status()') is null;
  assert (select cost_egp=211.50 from private.independent_purchases where purchased_at is not null);
end $$;
rollback;
