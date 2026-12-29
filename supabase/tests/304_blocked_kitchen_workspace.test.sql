\set ON_ERROR_STOP on
\set keep_mfa_authority_fixture 1
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
alter table auth.users add column is_anonymous boolean default false;
\ir ../migrations/224_home_kitchens_and_private_chefs.sql
\ir ../migrations/304_blocked_kitchen_workspace.sql

begin;
set local plpgsql.check_asserts = on;
do $test$
declare
  cook uuid := gen_random_uuid();
  buyer uuid := gen_random_uuid();
  provider uuid := gen_random_uuid();
  job uuid := gen_random_uuid();
  original jsonb;
begin
  insert into auth.users(id,is_anonymous) values(cook,false),(buyer,false);
  insert into public.users(id,role)
    select actor,'customer' from unnest(array[cook,buyer]) actor
    where not exists(select from public.users u where u.id=actor);
  insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
    values(provider,cook,'Test chef','Test area','',true,true,'approved');
  insert into private.kitchen_bookings(id,request_digest,customer_id,provider_id,kind,title,status,
      service_at,hours,guests,location,details,total_egp,quote_details)
    values(job,'test',buyer,provider,'chef','Dinner','confirmed',now()+interval '1 day',
      2,4,'Private address','Private notes',800,'Private quote');
  -- Also exercise the contact projection when the phone migration is installed.
  if exists(select from pg_attribute where attrelid='private.kitchen_bookings'::regclass
            and attname='contact_phone' and not attisdropped) then
    update private.kitchen_bookings set contact_phone='+447700900123' where id=job;
  end if;

  assert not has_table_privilege('authenticated','private.kitchen_booking_cards','SELECT');
  set local role authenticated;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',cook,'role','authenticated')::text,true);
  original := public.kitchen_workspace();
  assert original->'access_blocked' = 'false'::jsonb;
  assert original->'bookings'->0 @> jsonb_build_object('id',job,'location','Private address',
      'details','Private notes','quote_details','Private quote','status','confirmed');
  reset role;

  update public.users set is_blocked=true where id=cook;
  set local role authenticated;
  -- Same session and JWT. No provider, counts, contacts, locations or notes.
  assert public.kitchen_workspace() =
    '{"access_blocked":true,"provider":null,"batches":[],"bookings":[]}'::jsonb;
  assert public.kitchen_my_bookings()='[]'::jsonb;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',buyer,'role','authenticated')::text,true);
  assert public.kitchen_my_bookings()->0->>'id'=job::text;
  assert public.kitchen_workspace()->'bookings'='[]'::jsonb;
  reset role;

  update public.users set is_blocked=false where id=cook;
  set local role authenticated;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',cook,'role','authenticated')::text,true);
  assert public.kitchen_workspace() = original;
  reset role;
end;
$test$;
rollback;
