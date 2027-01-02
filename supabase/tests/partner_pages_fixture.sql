-- Synthetic tables only. The other migration tests cover each underlying
-- approval authority. Simulate a role + MFA gate to exercise these readers.
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema private;
create function private.require_admin_with_code() returns void language plpgsql stable as $$
begin
  if current_setting('test.actor',true) is distinct from 'verified_admin' then
    raise exception 'MFA_REQUIRED' using errcode='23514';
  end if;
end $$;
create function pg_temp.denied(query text) returns void language plpgsql as $$
begin
  execute query;
  raise exception 'unexpected access %',query;
exception when check_violation then
  assert sqlerrm='MFA_REQUIRED';
end $$;
grant execute on function pg_temp.denied(text) to authenticated;

create table public.users(id uuid primary key,email text);
create table auth.users(id uuid primary key,last_sign_in_at timestamptz);
create table public.restaurants(id uuid primary key default gen_random_uuid(),name text,phone text,zone text,address text,place_id text,
  vertical_id text default 'food',merchant_type text default 'third_party',is_active boolean default false,is_open boolean default false,
  created_at timestamptz default now(),onboarding_status text default 'submitted',commission_pct numeric default 15,onboarding_rejection_reason text);
create table public.drivers(id uuid primary key default gen_random_uuid(),profile_id uuid,name text,phone text,vehicle text,plate text,
  is_active boolean default true,is_verified boolean default false,last_ping_at timestamptz,created_at timestamptz default now());
create type public.kyc_subject_type as enum ('driver','restaurant');
create type public.kyc_doc_status as enum ('pending','approved','rejected');
create table public.kyc_documents(id uuid primary key default gen_random_uuid(),subject_type public.kyc_subject_type,subject_id uuid,
  doc_type text,status public.kyc_doc_status default 'pending',review_note text,storage_path text,created_at timestamptz default now());
create table public.restaurant_claims(id uuid default gen_random_uuid(),restaurant_id uuid,status text default 'pending',
  created_at timestamptz default now(),decided_at timestamptz,decision_reason text,contact_name text,contact_phone text,
  claimant_role text,note text,profile_id uuid);
create table private.menu_files(restaurant_id uuid,used_at timestamptz);
create table private.shown_closed(restaurant_id uuid);
create table private.removed_partners(kind text,record_id uuid);
create function private.is_shown_closed(uuid) returns boolean language sql stable as
  $$select exists(select from private.shown_closed where restaurant_id=$1)$$;
create function private.is_removed(text,uuid) returns boolean language sql stable as
  $$select exists(select from private.removed_partners where kind=$1 and record_id=$2)$$;
create function private.partner_documents_ready(uuid,text) returns boolean language sql stable as $$select false$$;
