\set ON_ERROR_STOP on
-- First entry only, on a current, hidden pickup after the separate admin check.
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema private;
create table public.restaurants (
  id uuid primary key default gen_random_uuid(), current_registration boolean default true,
  is_active boolean default false, is_open boolean default false, onboarding_status text default 'submitted',
  payout_method text, payout_holder text, payout_wallet text, payout_bank_name text, payout_iban text, updated_at timestamptz
);
create function private.require_admin_with_code() returns void language plpgsql as $$
begin
  if current_setting('test.admin',true) is distinct from 'yes' then raise exception 'MFA_REQUIRED' using errcode='23514'; end if;
end $$;
create function private.store_pickup_current(r public.restaurants) returns boolean language sql as $$ select r.current_registration $$;
create function private.partner_mobile(text) returns text language sql as $$ select '+20'||substr($1,2) where $1 ~ '^010[0-9]{8}$' $$;
create function private.partner_payee_ready(r public.restaurants) returns boolean language sql as $$
  select r.payout_holder is not null and case r.payout_method when 'wallet' then r.payout_wallet is not null
    when 'bank' then r.payout_bank_name is not null and r.payout_iban is not null else false end
$$;
create table private.changes(action text, kind text, id uuid, fields text[]);
create function private.log_admin_change(text,text,uuid,text[]) returns void language sql as $$
 insert into private.changes values($1,$2,$3,$4)
$$;
\ir ../migrations/340_store_pickup_payee.sql
create function pg_temp.expect_failure(site uuid, reason text, wallet text default '01000000000',
  bank text default null, iban text default null) returns void language plpgsql as $$
begin
  perform public.admin_set_store_pickup_payee(site,'Fixture',wallet,bank,iban);
  raise exception 'unexpected success';
exception when check_violation then assert sqlerrm=reason,sqlerrm;
end $$;
do $$
declare
  branch uuid; iban text := 'EG'||repeat('0',27);
  signature text := 'public.admin_set_store_pickup_payee(uuid,text,text,text,text)';
begin
  assert has_function_privilege('authenticated',signature,'execute');
  assert not has_function_privilege('anon',signature,'execute');
  insert into restaurants default values returning id into branch;
  perform pg_temp.expect_failure(branch,'MFA_REQUIRED');
  perform set_config('test.admin','yes',true);
  perform pg_temp.expect_failure(gen_random_uuid(),'PAYOUT_LOCKED');
  update restaurants set current_registration=false;
  perform pg_temp.expect_failure(branch,'PAYOUT_LOCKED');
  update restaurants set current_registration=true,is_active=true;
  perform pg_temp.expect_failure(branch,'PAYOUT_LOCKED');
  update restaurants set is_active=false,onboarding_status='draft';
  perform pg_temp.expect_failure(branch,'PAYOUT_LOCKED');
  update restaurants set onboarding_status='submitted',payout_holder='Existing';
  perform pg_temp.expect_failure(branch,'PAYOUT_LOCKED');
  update restaurants set payout_holder=null;
  perform pg_temp.expect_failure(branch,'PAYOUT_REQUIRED',null);
  perform pg_temp.expect_failure(branch,'PAYOUT_REQUIRED','01000000000','Bank',iban);
  perform pg_temp.expect_failure(branch,'PAYOUT_REQUIRED','invalid');
  perform pg_temp.expect_failure(branch,'PAYOUT_REQUIRED',null,'Bank','EG00');
  perform pg_temp.expect_failure(branch,'PAYOUT_REQUIRED',null,null,iban);
  assert not exists(select from private.changes);
  perform admin_set_store_pickup_payee(branch,' Fixture ','01000000000',null,null);
  perform pg_temp.expect_failure(branch,'PAYOUT_LOCKED',null,'Other Bank',iban);
  assert (select payout_holder='Fixture' and payout_wallet='+201000000000' and payout_method='wallet'
           and not is_active and not is_open and onboarding_status='submitted' from restaurants);
  insert into restaurants(onboarding_status) values('rejected') returning id into branch;
  perform admin_set_store_pickup_payee(branch,'Fixture',null,'Bank','eg '||repeat('0',27));
  assert (select payout_iban='EG'||repeat('0',27) and payout_method='bank' and payout_wallet is null
           and onboarding_status='rejected' from restaurants where id=branch);
  assert (select count(*)=2 and bool_and(fields=array['pickup_payee']) from private.changes);
end $$;
\ir ../../scripts/rollback-340-store-pickup-payee.sql
do $$ begin
  assert to_regprocedure('public.admin_set_store_pickup_payee(uuid,text,text,text,text)') is null;
  assert (select count(*)=2 from restaurants r where private.partner_payee_ready(r));
end $$;
rollback;
