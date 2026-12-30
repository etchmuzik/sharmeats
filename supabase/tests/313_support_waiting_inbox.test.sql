\set ON_ERROR_STOP on
-- Reuse the real 151/184/232 support pipeline with the 311 waiting list on top.
\ir 232_order_support_reports.test.sql
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_namespace where nspname='private') then create schema private; end if;
end $$;
create table public.restaurant_claims(id uuid primary key default gen_random_uuid());
create table public.driver_applications(id uuid primary key default gen_random_uuid());
create table public.kyc_documents(id uuid primary key default gen_random_uuid(), subject_type text, subject_id uuid,
  doc_type text, status text not null default 'pending', created_at timestamptz not null default clock_timestamp());
create table public.fx_rates(id uuid primary key default gen_random_uuid(), quote_currency text, status text, stale_after timestamptz);
alter table public.users add column role text default 'customer', add column display_name text default 'Customer';
create or replace function public.auth_role() returns text language sql stable as $$ select role from public.users where id=auth.uid() $$;
create function public.require_admin() returns void language plpgsql as $$ begin
 if public.auth_role() is distinct from 'admin' then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if; end $$;
create or replace function public.ops_alert(text) returns void language sql set search_path=public as $$ insert into alert_fixture values($1) $$;

insert into public.users(id,role) values
 ('00000000-0000-4000-8000-0000000000b1','customer'),('00000000-0000-4000-8000-0000000000b2','customer'),
 ('00000000-0000-4000-8000-0000000000b3','customer'),('00000000-0000-4000-8000-0000000000b9','admin'),
 ('00000000-0000-4000-8000-0000000000b8','dispatcher');
\ir ../migrations/311_team_alerts.sql
delete from private.support_waiting; -- the fixtures of the shared pipeline
\ir ../migrations/313_support_waiting_inbox.sql

do $$
declare
  oldest uuid := '00000000-0000-4000-8000-0000000000b1'; newer uuid := '00000000-0000-4000-8000-0000000000b2';
  urgent uuid := '00000000-0000-4000-8000-0000000000b3'; actor uuid; kase uuid; ids uuid[]; r record; seen timestamptz;
begin
  assert not has_function_privilege('anon','public.support_waiting_queue(integer)','execute');
  assert not has_function_privilege('anon','public.support_no_reply_needed(uuid,uuid,timestamptz)','execute');
  foreach actor in array array[oldest,'00000000-0000-4000-8000-0000000000b8'::uuid] loop
    perform set_config('test.uid',actor::text,true);
    begin perform public.support_waiting_queue(); raise exception 'unexpected queue access';
    exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
    begin perform public.support_no_reply_needed(oldest,null,now()); raise exception 'unexpected clear access';
    exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
  end loop;
  perform set_config('test.uid','00000000-0000-4000-8000-0000000000b9',true);

  insert into public.support_messages(user_id,body,created_at) values
    (oldest,'First question','2027-01-10 09:00 Africa/Cairo'),(oldest,'Second line','2027-01-10 09:01 Africa/Cairo'),
    (newer,'Later question','2027-01-10 14:00 Africa/Cairo');
  insert into public.support_cases(customer_id,reason_code,priority) values(urgent,'food_safety','urgent') returning id into kase;
  insert into public.support_messages(user_id,case_id,body,created_at) values(urgent,kase,'Urgent case','2027-01-10 15:00 Africa/Cairo');
  -- An automatic reply leaves the customer waiting and does not hide what they wrote.
  insert into public.support_messages(user_id,from_support,body,automatic,created_at) values(oldest,true,'Automatic words',true,'2027-01-10 09:02 Africa/Cairo');

  select array_agg(q.customer_id) into ids from public.support_waiting_queue() q;
  assert ids = array[urgent,oldest,newer], 'urgent first, then the longest wait';
  select * into r from public.support_waiting_queue() q where q.customer_id=oldest;
  assert r.case_id is null and r.unread=2 and r.last_body='Second line';
  assert r.waiting_since='2027-01-10 09:00 Africa/Cairo' and r.reply_due_at='2027-01-10 13:00 Africa/Cairo';
  select * into r from public.support_waiting_queue() q where q.customer_id=urgent;
  assert r.case_id=kase and r.priority='urgent' and r.reason_code='food_safety';

  -- Clearing stops when a newer message arrived, and a case nobody answered cannot be cleared.
  seen := '2027-01-10 09:00 Africa/Cairo';
  assert not public.support_no_reply_needed(oldest,null,seen);
  assert public.support_no_reply_needed(oldest,null,'2027-01-10 09:01 Africa/Cairo');
  assert not exists(select from public.support_waiting_queue() q where q.customer_id=oldest);
  begin perform public.support_no_reply_needed(urgent,kase,'2027-01-10 15:00 Africa/Cairo'); raise exception 'case cleared unanswered';
  exception when check_violation then assert sqlerrm='CASE_NEEDS_REPLY'; end;
  -- The customer writes again: they are waiting again.
  insert into public.support_messages(user_id,body) values(oldest,'One more thing');
  assert exists(select from public.support_waiting_queue() q where q.customer_id=oldest);
  begin perform public.support_waiting_queue(-1); raise exception 'negative page';
  exception when check_violation then assert sqlerrm='INVALID_FILTER'; end;
end $$;
\echo Waiting list: urgent first, longest wait next, admins only, nothing cleared by accident.
rollback;
