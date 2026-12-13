\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
create schema extensions;
create schema auth;
create type public.app_role as enum ('customer','merchant_staff','dispatcher','admin');
create table public.users(id uuid primary key, role public.app_role not null, is_blocked boolean not null default false);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('test.actor',true),'')::uuid $$;
create function public.auth_role() returns public.app_role language sql stable security definer as
  $$ select role from public.users where id=auth.uid() $$;
create function public.require_admin() returns void language plpgsql as $$
begin
  if public.auth_role() is distinct from 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode='23514';
  end if;
  if current_setting('test.mfa_required',true)='yes' then
    raise exception 'MFA_REQUIRED' using errcode='23514';
  end if;
end $$;
create function public.ops_can(p_capability text) returns boolean language sql stable as
  $$ select p_capability='manage_finance' and current_setting('test.deny_ops',true) is distinct from 'yes' $$;
create function private.require_ops_capability(p_capability text) returns void language plpgsql as $$
begin
  if not public.ops_can(p_capability) then
    raise exception 'NOT_AUTHORIZED' using errcode='23514';
  end if;
end $$;
create type public.merchant_type as enum ('third_party','own_brand');
create table public.restaurants(
  id uuid primary key, name text not null, merchant_type public.merchant_type not null default 'third_party',
  vertical_id text not null default 'food', is_active boolean not null default true, is_open boolean not null default true
);
-- Mirror the catalog gate and the effective open state from 247.
create function public.get_restaurant_availability(p_restaurant_ids uuid[], p_at timestamptz default null)
returns table(restaurant_id uuid,is_open boolean) language sql stable security definer as $$
  select r.id,r.is_open from public.restaurants r where r.id=any(p_restaurant_ids)
    and r.is_active and r.vertical_id='food' and current_setting('test.hidden',true) is distinct from 'yes'
$$;
-- Reproduce the broad Data API defaults that the migration must revoke.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
\ir ../migrations/288_sponsored_placements.sql

do $test$
declare
  today date := (statement_timestamp() at time zone 'Africa/Cairo')::date;
  admin_id uuid := gen_random_uuid();
  venue uuid := gen_random_uuid();
  another uuid := gen_random_uuid();
  home_id uuid;
  next_id uuid;
  browse_id uuid;
  replacement_id uuid;
  unpaid_id uuid;
  actor text;
  client text;
  invalid record;
  card record;
begin
  assert (select relrowsecurity from pg_class where oid='public.sponsored_placements'::regclass);
  foreach client in array array['anon','authenticated'] loop
    assert not has_table_privilege(client,'public.sponsored_placements','select,insert,update,delete,truncate,references,trigger');
    assert has_function_privilege(client,'active_sponsored_placement(text)','execute');
    assert has_function_privilege(client,'record_sponsored_event(uuid,text)','execute');
  end loop;
  assert not has_function_privilege('anon','admin_sponsored_placements()','execute');
  assert not has_function_privilege('anon','admin_book_sponsored_placement(uuid,text,date,date,integer)','execute');
  assert not has_function_privilege('anon','admin_update_sponsored_placement(uuid,text)','execute');

  insert into users values (admin_id,'admin',false), (gen_random_uuid(),'admin',true),
    (gen_random_uuid(),'customer',false), (gen_random_uuid(),'merchant_staff',false), (gen_random_uuid(),'dispatcher',false);
  insert into restaurants(id,name) values (venue,'Grill'), (another,'Bistro');
  insert into restaurants(id,name,merchant_type,vertical_id,is_active) values
    (gen_random_uuid(),'Own kitchen','own_brand','food',true),
    (gen_random_uuid(),'Shop','third_party','grocery',true),
    (gen_random_uuid(),'Inactive','third_party','food',false);

  -- Use a different session date to catch an accidental dependency on CURRENT_DATE.
  perform set_config('timezone',case when (statement_timestamp() at time zone 'Pacific/Kiritimati')::date=today
    then 'Pacific/Pago_Pago' else 'Pacific/Kiritimati' end,true);
  execute 'set local role authenticated';
  perform set_config('test.actor',admin_id::text,true);
  perform set_config('test.mfa_required','yes',true);
  begin
    perform admin_sponsored_placements();
    raise exception 'admin assurance bypassed';
  exception when check_violation then assert sqlerrm='MFA_REQUIRED'; end;
  perform set_config('test.mfa_required','no',true);
  perform set_config('test.deny_ops','yes',true);
  begin
    perform admin_book_sponsored_placement(venue,'home',today,today,500);
    raise exception 'finance capability bypassed';
  exception when check_violation then assert sqlerrm='MFA_REQUIRED'; end;
  perform set_config('test.deny_ops','no',true);
  for invalid in select * from (values
    ('search',today,today,500), (null,today,today,500), ('home',today-1,today,500),
    ('home',today+1,today,500), ('home',null,today,500), ('home',today,null,500), ('home',today,'infinity'::date,500),
    ('home',today,today,0), ('home',today,today,-1), ('home',today,today,null)
  ) v(slot,first_day,last_day,fee) loop
    begin
      perform admin_book_sponsored_placement(venue,invalid.slot,invalid.first_day,invalid.last_day,invalid.fee);
      raise exception 'accepted invalid booking %',invalid;
    exception when check_violation then assert sqlerrm='INVALID_BOOKING',sqlerrm; end;
  end loop;
  execute 'reset role';
  for invalid in select id from restaurants where id not in (venue,another) union all select gen_random_uuid() loop
    begin
      perform admin_book_sponsored_placement(invalid.id,'home',today,today,500);
      raise exception 'accepted ineligible restaurant';
    exception when check_violation then assert sqlerrm='INELIGIBLE_RESTAURANT',sqlerrm; end;
  end loop;

  execute 'set local role authenticated';
  home_id := admin_book_sponsored_placement(venue,'home',today,today+1,500);
  assert (select status='reserved' and fee_egp=500 and restaurant_name='Grill' and paid_at is null and eligible
    from admin_sponsored_placements() where id=home_id);
  begin
    perform admin_book_sponsored_placement(another,'home',today+1,today+2,800);
    raise exception 'sold the final inclusive day twice';
  exception when check_violation then assert sqlerrm='SLOT_TAKEN',sqlerrm; end;
  next_id := admin_book_sponsored_placement(another,'home',today+2,today+2,300);
  browse_id := admin_book_sponsored_placement(another,'browse',today,today+1,700);
  perform admin_update_sponsored_placement(next_id,'pay');
  assert (select status='scheduled' and paid_at is not null from admin_sponsored_placements() where id=next_id);
  assert not exists(select from active_sponsored_placement('home')), 'unpaid or future sponsor visible';
  perform record_sponsored_event(home_id,'view');
  perform record_sponsored_event(next_id,'tap');

  -- An absent JWT, a deleted user, a blocked admin and unrelated roles all fail closed.
  execute 'reset role';
  for actor in select id::text from users where id<>admin_id union all select '' union all select gen_random_uuid()::text loop
    execute 'set local role authenticated';
    perform set_config('test.actor',actor,true);
    begin perform admin_sponsored_placements(); raise exception 'unauthorized read';
    exception when insufficient_privilege then assert sqlerrm='NOT_AUTHORIZED'; end;
    begin perform admin_book_sponsored_placement(venue,'browse',today+3,today+3,100); raise exception 'unauthorized sale';
    exception when insufficient_privilege then assert sqlerrm='NOT_AUTHORIZED'; end;
    begin perform admin_update_sponsored_placement(home_id,'pay'); raise exception 'unauthorized payment';
    exception when insufficient_privilege then assert sqlerrm='NOT_AUTHORIZED'; end;
    execute 'reset role';
  end loop;
  perform set_config('test.actor',admin_id::text,true);
  update restaurants set is_active=false where id=venue;
  begin perform admin_update_sponsored_placement(home_id,'pay'); raise exception 'activated inactive restaurant';
  exception when check_violation then assert sqlerrm='INELIGIBLE_RESTAURANT'; end;
  update restaurants set is_active=true where id=venue;
  execute 'set local role authenticated';
  perform admin_update_sponsored_placement(home_id,'pay');
  perform admin_update_sponsored_placement(browse_id,'pay');
  begin perform admin_update_sponsored_placement(home_id,'pay'); raise exception 'recorded duplicate payment';
  exception when check_violation then assert sqlerrm='INVALID_ACTION'; end;
  begin perform admin_update_sponsored_placement(home_id,'refund'); raise exception 'refunded without cancellation';
  exception when check_violation then assert sqlerrm='INVALID_ACTION'; end;

  execute 'set local role anon';
  perform set_config('test.actor','',true);
  select * into strict card from active_sponsored_placement('home');
  assert card.placement_id=home_id and card.restaurant_id=venue;
  assert to_jsonb(card)-array['placement_id','restaurant_id','remaining_seconds']='{}'::jsonb, 'private booking details leaked';
  assert abs(card.remaining_seconds-extract(epoch from
    (((today+2)::timestamp at time zone 'Africa/Cairo')-statement_timestamp())))<=1, 'wrong Cairo expiry';
  assert (select placement_id=browse_id and restaurant_id=another from active_sponsored_placement('browse'));
  assert not exists(select from active_sponsored_placement('checkout'));
  perform record_sponsored_event(home_id,'view');
  perform record_sponsored_event(home_id,'tap');
  perform record_sponsored_event(home_id,'fake');
  perform set_config('test.hidden','yes',true);
  assert not exists(select from active_sponsored_placement('home'));
  perform record_sponsored_event(home_id,'tap');
  perform set_config('test.hidden','no',true);
  execute 'reset role';

  update restaurants set is_open=false where id=venue;
  assert not exists(select from active_sponsored_placement('home'));
  perform record_sponsored_event(home_id,'view');
  update restaurants set is_open=true, is_active=false where id=venue;
  assert not exists(select from active_sponsored_placement('home'));
  perform set_config('test.actor',admin_id::text,true);
  assert (select not eligible from admin_sponsored_placements() where id=home_id);
  update restaurants set is_active=true,merchant_type='own_brand' where id=venue;
  assert not exists(select from active_sponsored_placement('home'));
  update restaurants set merchant_type='third_party' where id=venue;

  execute 'set local role authenticated';
  assert (select status='active' and views=1 and taps=1 from admin_sponsored_placements() where id=home_id);
  assert not exists(select from admin_sponsored_placements() where id<>home_id and (views<>0 or taps<>0));
  begin perform admin_update_sponsored_placement(home_id,'cancel'); raise exception 'cancelled a newly paid booking from a stale screen';
  exception when check_violation then assert sqlerrm='INVALID_ACTION'; end;
  assert (select status='active' from admin_sponsored_placements() where id=home_id);
  perform admin_update_sponsored_placement(home_id,'cancel_paid');
  assert not exists(select from active_sponsored_placement('home'));
  perform record_sponsored_event(home_id,'tap');
  assert (select status='cancelled' and paid_at is not null and cancelled_at is not null and refunded_at is null and taps=1
    from admin_sponsored_placements() where id=home_id);
  replacement_id := admin_book_sponsored_placement(another,'home',today,today+1,600);
  perform admin_update_sponsored_placement(home_id,'refund');
  assert (select refunded_at is not null from admin_sponsored_placements() where id=home_id);
  begin perform admin_update_sponsored_placement(home_id,'refund'); raise exception 'recorded duplicate refund';
  exception when check_violation then assert sqlerrm='INVALID_ACTION'; end;
  perform admin_update_sponsored_placement(replacement_id,'cancel');
  begin perform admin_update_sponsored_placement(replacement_id,'pay'); raise exception 'activated cancelled reservation';
  exception when check_violation then assert sqlerrm='INVALID_ACTION'; end;
  begin perform admin_update_sponsored_placement(replacement_id,'refund'); raise exception 'refunded unpaid booking';
  exception when check_violation then assert sqlerrm='INVALID_ACTION'; end;

  -- Simulate the end of both a prepaid and an unpaid window.
  unpaid_id := admin_book_sponsored_placement(another,'home',today,today,400);
  execute 'reset role';
  assert (select created_by=admin_id and paid_by=admin_id and cancelled_by=admin_id and refunded_by=admin_id
    from sponsored_placements where id=home_id), 'missing operator record';
  update sponsored_placements set starts_on=today-2, ends_on=today-1 where id=browse_id;
  update sponsored_placements set starts_on=today-1, ends_on=today-1 where id=unpaid_id;
  execute 'set local role authenticated';
  assert not exists(select from active_sponsored_placement('browse'));
  perform record_sponsored_event(browse_id,'view');
  assert (select status='ended' and views=0 from admin_sponsored_placements() where id=browse_id);
  begin perform admin_update_sponsored_placement(browse_id,'cancel_paid'); raise exception 'cancelled ended booking';
  exception when check_violation then assert sqlerrm='INVALID_ACTION'; end;
  begin perform admin_update_sponsored_placement(unpaid_id,'pay'); raise exception 'accepted payment after expiry';
  exception when check_violation then assert sqlerrm='INVALID_ACTION'; end;
  execute 'reset role';
end $test$;
rollback;
