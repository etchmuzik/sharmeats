\set ON_ERROR_STOP on
begin;
do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end;
$$;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$
  select '11111111-1111-4111-8111-111111111111'::uuid
$$;
create function public.auth_role() returns text language sql stable as $$ select 'admin'::text $$;
create table public.users (id uuid primary key);
create table public.orders (id uuid primary key, user_id uuid not null, total_egp integer not null);
create table public.platform_settings (key text primary key, value jsonb);
create table public.credit_ledger (user_id uuid, delta_egp integer, reason text, ref_order_id uuid, note text, actor_id uuid);
create unique index one_sla_per_order on public.credit_ledger(ref_order_id) where reason = 'sla_late';
create table public.customer_credit_balance (user_id uuid primary key, balance_egp integer, updated_at timestamptz default now());

\ir ../migrations/130_admin_issue_credit.sql
\ir ../migrations/241_order_credit_ceiling.sql

do $$
declare
  shopper uuid := '22222222-2222-4222-8222-222222222222';
  other_user uuid := '33333333-3333-4333-8333-333333333333';
  purchase uuid := '44444444-4444-4444-8444-444444444444';
  wallet integer;
begin
  insert into public.users(id) values (shopper), (other_user);
  insert into public.orders values (purchase, shopper, 100);
  -- A returned gift/promo balance belongs to the shopper before the purchase.
  insert into public.credit_ledger values(shopper, 120, 'promo_release', purchase, null, null);
  insert into public.customer_credit_balance values (shopper, 120, now());
  perform public.admin_issue_credit(shopper, 70, 'refund', purchase);
  begin
    perform public.admin_issue_credit(shopper, 31, 'goodwill', purchase);
    raise exception 'expected ORDER_CREDIT_LIMIT_EXCEEDED';
  exception when check_violation then
    if sqlerrm <> 'ORDER_CREDIT_LIMIT_EXCEEDED' then raise; end if;
  end;
  begin
    perform public.admin_issue_credit(other_user, 1, 'refund', purchase);
    raise exception 'expected ORDER_CREDIT_RECIPIENT_MISMATCH';
  exception when check_violation then
    if sqlerrm <> 'ORDER_CREDIT_RECIPIENT_MISMATCH' then raise; end if;
  end;
  select balance_egp into wallet from public.customer_credit_balance where user_id = shopper;
  if wallet <> 190 then raise exception 'Refused transaction changed wallet: %', wallet; end if;
  -- A late-delivery entitlement can arrive after manual compensation.
  perform public.issue_credit(shopper, 45, 'sla_late', purchase);
  perform public.issue_credit(shopper, 45, 'sla_late', purchase);
  if (select sum(delta_egp) from public.credit_ledger where ref_order_id = purchase and reason in ('refund','goodwill','adjustment','sla_late')) <> 100 then
    raise exception 'Wrong order compensation after late delivery';
  end if;
  perform public.admin_issue_credit(shopper, 105, 'goodwill');
  select balance_egp into wallet from public.customer_credit_balance where user_id = shopper;
  if wallet <> 325 then raise exception 'Unlinked goodwill or restored promo changed: %', wallet; end if;
  if has_function_privilege('authenticated','public.issue_credit(uuid,integer,text,uuid,text)','execute') then
    raise exception 'Internal credit writer must remain role-restricted';
  end if;
end;
$$;
rollback;
