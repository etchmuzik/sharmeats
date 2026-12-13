-- Run on the fully migrated, seeded local Supabase stack. Fixtures and grants roll back.
\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;

do $$
begin
  assert exists (select from public.restaurants
    where id = 'e2e00000-0000-4000-8000-000000000010' and slug = 'fixture-restaurant'),
    'The disposable staging stack is required';
end $$;

create temporary table fixture_people (kind text primary key, id uuid default gen_random_uuid()) on commit drop;
insert into fixture_people(kind) values
  ('owner'), ('admin'), ('dispatcher'), ('all_grants'), ('unverified_ops'), ('merchant'),
  ('blocked_merchant'), ('pending_rider'), ('verified_rider'), ('suspended_rider');
insert into auth.users(id, raw_app_meta_data, raw_user_meta_data, email, email_confirmed_at)
select id, '{}'::jsonb, '{}'::jsonb, id||'@example.invalid', now() from fixture_people;
update public.users u set
  role = case
    when p.kind in ('owner','admin','unverified_ops') then 'admin'::public.app_role
    when p.kind in ('dispatcher','all_grants') then 'dispatcher'::public.app_role
    when p.kind in ('merchant','blocked_merchant') then 'merchant_staff'::public.app_role
    else 'driver'::public.app_role end,
  is_blocked = p.kind = 'blocked_merchant'
from fixture_people p where u.id = p.id;
insert into private.platform_owners(user_id) select id from fixture_people where kind = 'owner';
insert into auth.mfa_factors(id, user_id, factor_type, status, created_at, updated_at)
select gen_random_uuid(), id, 'totp', 'verified', now(), now() from fixture_people
where kind in ('owner','admin','dispatcher','all_grants');

create temporary table fixture_venues (kind text primary key, id uuid default gen_random_uuid()) on commit drop;
insert into fixture_venues(kind) values ('owner'), ('manager'), ('staff'), ('other');
insert into public.restaurants(id, slug, name, cover_image, zone, commission_pct)
select id, 'role-fixture-' || id, 'Role fixture ' || kind, '', 'naama', 15 from fixture_venues;
insert into public.restaurant_loyalty(restaurant_id) select id from fixture_venues
on conflict (restaurant_id) do nothing;
insert into public.merchant_staff(profile_id, restaurant_id, staff_role)
select p.id, v.id, v.kind from fixture_people p cross join fixture_venues v
where p.kind in ('merchant','blocked_merchant') and v.kind <> 'other';
insert into public.drivers(profile_id, name, status, is_active, is_verified)
select id, kind, 'offline', kind <> 'suspended_rider', kind <> 'pending_rider' from fixture_people
where kind in ('pending_rider','verified_rider','suspended_rider');

\ir fixture_driver_documents.sql
select pg_temp.driver_documents(r.id,a.id) from fixture_people r cross join fixture_people a
where r.kind='verified_rider' and a.kind='admin';

create function pg_temp.sign_in(subject text, assurance text default 'aal1') returns void
language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object(
    'sub', id, 'role', 'authenticated', 'aal', assurance)::text, true)
  from pg_temp.fixture_people where kind = subject;
$$;

-- Exercise each new key through the real owner RPC and the storage constraint, plus a legacy key.
do $$
declare
  target uuid := (select id from pg_temp.fixture_people where kind = 'all_grants');
  dispatcher uuid := (select id from pg_temp.fixture_people where kind = 'dispatcher');
  grantable text[] := array['view_orders','dispatch_orders','handle_support','issue_credits',
    'review_onboarding','manage_catalog','manage_finance','view_analytics'];
  capability text;
begin
  perform pg_temp.sign_in('owner','aal2');
  foreach capability in array grantable || array['delivery_access'] loop
    assert public.grant_platform_capability(target, capability, 'Fictional capability fixture', null) is not null,
      'Expected a grant receipt for ' || capability;
  end loop;
  perform public.grant_platform_capability(dispatcher, 'view_orders', 'Fictional dispatcher fixture', null);
  assert public.ops_can('manage_team') and public.ops_can('manage_money_settings'), 'Owner operations access';
  perform pg_temp.sign_in('all_grants','aal2');
  assert (public.my_ops_access()->'capabilities') = to_jsonb(grantable), 'Dispatcher grant vocabulary';
  assert not public.ops_can('delivery_access'), 'Legacy platform grants are separate from ops access';
end $$;

-- One merchant staffs three restaurants at different levels. Commission visibility is per venue.
do $$
declare
  owner_venue uuid := (select id from pg_temp.fixture_venues where kind = 'owner');
  manager_venue uuid := (select id from pg_temp.fixture_venues where kind = 'manager');
  staff_venue uuid := (select id from pg_temp.fixture_venues where kind = 'staff');
  other_venue uuid := (select id from pg_temp.fixture_venues where kind = 'other');
begin
  perform pg_temp.sign_in('merchant');
  assert (select count(*) = 3 from public.my_merchant_capabilities()), 'Three staffed restaurants';
  assert (select capabilities = public.merchant_capability_keys() from public.my_merchant_capabilities()
    where restaurant_id = owner_venue), 'Owner capabilities';
  assert (select capabilities = array['view_orders','update_order_status','toggle_availability','manage_menu',
    'manage_store','view_analytics','submit_kyc','manage_team'] from public.my_merchant_capabilities()
    where restaurant_id = manager_venue), 'Manager capabilities';
  assert (select capabilities = array['view_orders','update_order_status','toggle_availability']
    from public.my_merchant_capabilities() where restaurant_id = staff_venue), 'Kitchen staff capabilities';
  assert not public.merchant_can(other_venue, 'view_orders'), 'Public access is scoped to staffed restaurants';
  assert (select count(*) = 2 from public.my_restaurant_tiers()), 'Only owner and manager can see tiers';
  assert (select commission_pct = 15 from public.my_restaurant_tiers() where restaurant_id = owner_venue),
    'Owner sees venue commission';
  assert (select commission_pct is null from public.my_restaurant_tiers() where restaurant_id = manager_venue),
    'Manager sees tier without commission';
  perform pg_temp.sign_in('blocked_merchant');
  assert not public.merchant_can(owner_venue, 'manage_payouts'), 'Blocked owner access';
  assert not exists (select from public.my_merchant_capabilities()), 'Blocked membership directory';
  assert not exists (select from public.my_restaurant_tiers()), 'Blocked tier directory';
end $$;

do $$
declare rider_kind text;
begin
  perform pg_temp.sign_in('dispatcher');
  assert (public.my_ops_access()->'capabilities') = '[]'::jsonb, 'First-factor dispatcher';
  perform pg_temp.sign_in('dispatcher','aal2');
  assert (public.my_ops_access()->'capabilities') = '["view_orders"]'::jsonb, 'Read-only dispatcher';
  perform pg_temp.sign_in('unverified_ops','aal2');
  assert not public.ops_can('manage_operations'), 'Operations requires a verified factor';
  perform pg_temp.sign_in('admin','aal2');
  assert public.ops_can('manage_operations') and not public.ops_can('manage_team')
    and not public.ops_can('manage_money_settings'), 'Admin and platform-owner capabilities';
  assert (select state = 'not_a_driver' and not has_live_job from public.my_driver_state()), 'Non-driver state';
  foreach rider_kind in array array['pending','verified','suspended'] loop
    perform pg_temp.sign_in(rider_kind || '_rider');
    assert (select state = rider_kind and not has_live_job from public.my_driver_state()), rider_kind || ' driver state';
  end loop;
end $$;
-- Exercise the three public app descriptors under the same SQL role as PostgREST.
-- Establish each fixture identity before handing control to the client role.
select pg_temp.sign_in('dispatcher','aal2');
set local role authenticated;
select public.my_ops_access()->'capabilities' = '["view_orders"]'::jsonb as ops_access_ok \gset
reset role;
select pg_temp.sign_in('merchant');
set local role authenticated;
select (select count(*) from public.my_merchant_capabilities()) = 3
   and (select count(*) from public.my_restaurant_tiers()) = 2 as merchant_access_ok \gset
reset role;
select pg_temp.sign_in('verified_rider');
set local role authenticated;
select state = 'verified' and not has_live_job as rider_access_ok from public.my_driver_state() \gset
reset role;
select :'ops_access_ok'::boolean and :'merchant_access_ok'::boolean
   and :'rider_access_ok'::boolean as client_checks_ok \gset
\if :client_checks_ok
rollback;
\else
\echo 'Authenticated app descriptor assertion failed'
rollback;
\quit 1
\endif
