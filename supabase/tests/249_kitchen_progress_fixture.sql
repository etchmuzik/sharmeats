\set ON_ERROR_STOP on
-- Use the complete incident authority including pickup holds and item recovery.
\ir 240_order_handoff_interruptions.test.sql
alter table orders add column dropoff_preference text;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
create table storage.objects(bucket_id text,name text,primary key(bucket_id,name));
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
create or replace function public.auth_role() returns public.app_role language sql stable set search_path='' as $$select nullif(current_setting('test.role',true),'')::public.app_role$$;
create or replace function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
\ir ../migrations/194_proof_of_delivery.sql
\ir ../migrations/243_driver_proof_receipts.sql
\ir ../migrations/244_missing_delivery_photo_reviews.sql
alter table restaurants add column prep_time_high integer default 15;
alter table orders add column updated_at timestamptz default now();
\ir ../migrations/039_auto_advance_kitchen.sql
\ir ../migrations/249_kitchen_progress_recovery.sql
