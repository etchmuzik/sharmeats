\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema auth;
create schema storage;
create function auth.uid() returns uuid stable language sql as $$select nullif(current_setting('qa.actor',true),'')::uuid$$;
create function public.auth_role() returns text stable language sql as $$select current_setting('qa.role',true)$$;
create table public.orders(id uuid primary key,assigned_driver_id uuid,status text,dropoff_preference text);
create table public.drivers(id uuid primary key,profile_id uuid);
create table storage.objects(bucket_id text,name text,unique(bucket_id,name));
create table public.delivery_proofs(id uuid primary key default gen_random_uuid(),order_id uuid,driver_id uuid,storage_path text unique,dropoff_preference text);
\ir ../migrations/243_driver_proof_receipts.sql
do $$
declare
  actor uuid:=gen_random_uuid(); driver uuid:=gen_random_uuid(); ord uuid:=gen_random_uuid(); path text; proof uuid;
begin
  perform set_config('qa.actor',actor::text,true);
  perform set_config('qa.role','driver',true);
  insert into public.drivers values(driver,actor);
  insert into public.orders values(ord,driver,'delivered','leave_at_door');
  path:=actor::text||'/'||ord::text||'-12345.jpg';
  begin perform public.confirm_uploaded_delivery_proof(ord,path); raise exception 'Expected upload required';
  exception when check_violation then if sqlerrm<>'PROOF_UPLOAD_REQUIRED' then raise; end if; end;
  insert into storage.objects values('delivery-proof',path);
  proof:=public.record_delivery_proof(ord,path);
  if proof is null or public.confirm_uploaded_delivery_proof(ord,path)<>proof or
      (select count(*) from public.delivery_proofs)<>1 then raise exception 'Lost confirmation duplicated evidence'; end if;
  if (select dropoff_preference from public.delivery_proofs where id=proof)<>'leave_at_door' then raise exception 'Missing preference snapshot'; end if;
  perform set_config('qa.actor',gen_random_uuid()::text,true);
  begin perform public.confirm_uploaded_delivery_proof(ord,path); raise exception 'Expected assignment check';
  exception when check_violation then if sqlerrm<>'NOT_ASSIGNED_DRIVER' then raise; end if; end;
  if has_function_privilege('anon','public.confirm_uploaded_delivery_proof(uuid,text)','execute') then raise exception 'Anonymous receipt access'; end if;
end $$;
rollback;
