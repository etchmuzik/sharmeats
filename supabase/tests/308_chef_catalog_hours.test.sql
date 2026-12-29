-- A cook can offer both services. Pausing one must not hide the other.
\set ON_ERROR_STOP on
\set keep_mfa_authority_fixture 1
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
alter table auth.users add column is_anonymous boolean default false;
\ir ../migrations/224_home_kitchens_and_private_chefs.sql
\ir ../migrations/307_chef_hours.sql
\ir ../migrations/308_chef_catalog_hours.sql

begin;
set local plpgsql.check_asserts = on;
set local timezone = 'America/Los_Angeles';
do $test$
declare
  cook uuid := gen_random_uuid();
  chef uuid := gen_random_uuid();
  closed jsonb := '[[],[],[],[],[],[],[]]';
  week jsonb := '[[{"start":600,"end":720}],[],[],[],[],[],[]]';
  today date := (now() at time zone 'Africa/Cairo')::date;
  card jsonb;
begin
  insert into auth.users(id,is_anonymous) values(cook,false);
  insert into public.users(id,role) values(cook,'customer') on conflict do nothing;
  insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
    values(chef,cook,'Kitchen','Test area','',true,true,'approved');
  set local role anon;
  card := public.kitchen_catalog()->'providers'->0;
  assert card @> '{"offers_chef":false,"offers_meals":true}';
  assert not (card ?| array['owner_id','weekly','overrides','revision']);
  reset role;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',cook,'role','authenticated')::text,true);
  set local role authenticated;
  assert public.kitchen_workspace()->'provider' @> '{"offers_chef":true}';
  perform public.kitchen_save_chef_hours(week,'[]',0);
  assert public.kitchen_catalog()->'providers'->0 @> '{"offers_chef":true,"offers_meals":true}';
  perform public.kitchen_save_chef_hours(closed,'[]',1);
  assert public.kitchen_catalog()->'providers'->0 @> '{"offers_chef":false,"offers_meals":true}';
  perform public.kitchen_save_chef_hours(closed,
    jsonb_build_array(jsonb_build_object('date',today-1,'windows',week->0)),2);
  assert public.kitchen_catalog()->'providers'->0 @> '{"offers_chef":false}';
  perform public.kitchen_save_chef_hours(closed,
    jsonb_build_array(jsonb_build_object('date',today+1,'windows',week->0)),3);
  assert public.kitchen_catalog()->'providers'->0 @> '{"offers_chef":true}';
  reset role;
  update private.kitchen_providers set offers_chef=false where id=chef;
  assert public.kitchen_catalog()->'providers'->0 @> '{"offers_chef":false,"offers_meals":true}';
  update public.users set is_blocked=true where id=cook;
  assert public.kitchen_catalog()->'providers'='[]'::jsonb;
end;
$test$;
rollback;
