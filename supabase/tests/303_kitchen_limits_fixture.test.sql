-- Disposable local database only. Supply the small auth/profile slice needed
-- to run the kitchen lifecycle and two independent booking sessions in CI.
\set ON_ERROR_STOP on
\set keep_mfa_authority_fixture 1
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
alter table auth.users add column is_anonymous boolean default false;
alter table auth.mfa_factors
  add column factor_type text, add column friendly_name text, add column secret text,
  add column created_at timestamptz, add column updated_at timestamptz;
create function public.seed_kitchen_test_profile() returns trigger language plpgsql as $$
begin
  insert into public.users(id, role) values(new.id, 'customer');
  return new;
end;
$$;
create trigger seed_kitchen_profile after insert on auth.users
  for each row execute function public.seed_kitchen_test_profile();

\ir ../migrations/224_home_kitchens_and_private_chefs.sql
\ir ../migrations/303_kitchen_meal_limits_and_contact.sql
\ir 224_home_kitchens_and_private_chefs.test.sql
\ir 303_kitchen_meal_limits_and_contact.test.sql
\ir 224_kitchen_concurrency.test.sql
