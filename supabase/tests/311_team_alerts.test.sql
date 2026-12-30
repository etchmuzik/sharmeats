\set ON_ERROR_STOP on
-- Reuse the real 151/184/232 support pipeline; ops_alert writes to alert_fixture.
\ir 232_order_support_reports.test.sql
begin;
set local plpgsql.check_asserts = on;
do $$ begin
  if not exists(select from pg_namespace where nspname='private') then create schema private; end if;
end $$;
create table public.restaurant_claims(id uuid primary key default gen_random_uuid());
create table public.driver_applications(id uuid primary key default gen_random_uuid(), full_name text, phone text);
create table public.kyc_documents(id uuid primary key default gen_random_uuid(), subject_type text, subject_id uuid,
  doc_type text, status text not null default 'pending', created_at timestamptz not null default clock_timestamp());
create table public.fx_rates(id uuid primary key default gen_random_uuid(), quote_currency text, status text, stale_after timestamptz);
insert into public.fx_rates(quote_currency,status,stale_after) values
 ('EUR','active',now()-interval '1 day'),('USD','active',now()+interval '1 day'),
 ('GBP','active',now()+interval '1 day'),('RUB','active',now()+interval '1 day');
-- A conversation that was already waiting before this change, and one already answered.
insert into public.users values ('00000000-0000-4000-8000-0000000000a1'),('00000000-0000-4000-8000-0000000000a2'),
 ('00000000-0000-4000-8000-0000000000a3'),('00000000-0000-4000-8000-0000000000a4'),('00000000-0000-4000-8000-0000000000a5');
insert into public.support_messages(user_id,from_support,body,created_at) values
 ('00000000-0000-4000-8000-0000000000a1',false,'Old question',now()-interval '20 days'),
 ('00000000-0000-4000-8000-0000000000a1',false,'Old follow up',now()-interval '19 days'),
 ('00000000-0000-4000-8000-0000000000a2',false,'Answered',now()-interval '9 days'),
 ('00000000-0000-4000-8000-0000000000a2',true,'Reply',now()-interval '8 days');
create or replace function public.ops_alert(text) returns void language sql set search_path=public as $$ insert into alert_fixture values($1) $$;
delete from public.alert_fixture;
\ir ../migrations/311_team_alerts.sql

do $$
declare
  c uuid := '00000000-0000-4000-8000-0000000000a3'; d uuid := '00000000-0000-4000-8000-0000000000a4';
  other uuid := '00000000-0000-4000-8000-0000000000a5';
  shop uuid := gen_random_uuid(); rider uuid := gen_random_uuid(); n int; kase uuid; txt text;
begin
  -- Access.
  assert not has_table_privilege('authenticated','private.support_waiting','select,insert,update,delete');
  assert not has_table_privilege('anon','private.team_alert_log','select,insert,update,delete');
  assert not has_function_privilege('authenticated','private.team_alert(text,text)','execute');
  assert not has_function_privilege('anon','private.support_reminder_sweep()','execute');
  assert not has_function_privilege('authenticated','public.fx_rates_health_sweep()','execute');
  -- Backfill keeps the old unanswered chat, once, already reminded, and says nothing.
  assert (select count(*) from private.support_waiting where user_id='00000000-0000-4000-8000-0000000000a1' and reminded_at is not null)=1;
  assert not exists(select from private.support_waiting where user_id='00000000-0000-4000-8000-0000000000a2');
  assert (select count(*) from public.alert_fixture)=0;

  -- One alert per waiting conversation, however many messages.
  insert into public.support_messages(user_id,body) values(c,'Private words 01000000000');
  insert into public.support_messages(user_id,body) values(c,'Again');
  assert (select count(*) from public.alert_fixture)=1;
  select body into txt from public.alert_fixture;
  assert txt not like '%Private%' and txt not like '%0100%' and txt not like '%'||c||'%';
  -- Software replies do not count as an answer. A person's reply does.
  insert into public.support_messages(user_id,from_support,body,automatic) values(c,true,'Automatic',true);
  assert exists(select from private.support_waiting where user_id=c);
  insert into public.support_messages(user_id,from_support,body) values(c,true,'Person');
  assert not exists(select from private.support_waiting where user_id=c);
  insert into public.support_messages(user_id,body) values(c,'New question');
  assert (select count(*) from public.alert_fixture)=2;

  -- A case and the general chat are separate; an urgent case is not paged twice; closing clears it.
  delete from public.alert_fixture;
  insert into public.support_cases(customer_id,reason_code,priority) values(d,'other','normal') returning id into kase;
  insert into public.support_messages(user_id,case_id,body) values(d,kase,'Case message');
  insert into public.support_messages(user_id,body) values(d,'General message');
  assert (select count(*) from public.alert_fixture)=2;
  update public.support_cases set status='resolved',resolution_code='explained',resolved_at=now() where id=kase;
  assert (select count(*) from private.support_waiting where user_id=d)=1;
  delete from public.alert_fixture;
  insert into public.support_cases(customer_id,reason_code,priority) values(other,'food_safety','urgent') returning id into kase;
  insert into public.support_messages(user_id,case_id,body) values(other,kase,'Urgent message');
  assert (select count(*) from public.alert_fixture)=1;
  assert exists(select from private.support_waiting where case_id=kase);

  -- Only minutes inside noon to midnight, Cairo, count.
  assert private.support_due_at('2027-01-10 02:00 Africa/Cairo')='2027-01-10 13:00 Africa/Cairo';
  assert private.support_due_at('2027-01-10 15:20 Africa/Cairo')='2027-01-10 16:20 Africa/Cairo';
  assert private.support_due_at('2027-01-10 23:30 Africa/Cairo')='2027-01-11 12:30 Africa/Cairo';
  -- Across the change to and from summer time.
  assert private.support_due_at('2027-04-29 23:30 Africa/Cairo')='2027-04-30 12:30 Africa/Cairo';
  assert private.support_due_at('2027-10-28 23:30 Africa/Cairo')='2027-10-29 12:30 Africa/Cairo';
  assert private.support_is_open('2027-01-10 12:00 Africa/Cairo') and private.support_is_open('2027-01-10 23:59 Africa/Cairo');
  assert not private.support_is_open('2027-01-10 00:00 Africa/Cairo') and not private.support_is_open('2027-01-10 11:59 Africa/Cairo');

  -- Reminders: none while closed, one while open, never a second.
  delete from public.alert_fixture;
  update private.support_waiting set since=now()-interval '3 days';
  update public.platform_settings set value='"00:00"' where key='support_opens_at';
  update public.platform_settings set value='"00:00"' where key='support_closes_at';
  assert private.support_reminder_sweep()=0 and (select count(*) from public.alert_fixture)=0;
  update public.platform_settings set value='"24:00"' where key='support_closes_at';
  select count(*) into n from private.support_waiting where reminded_at is null;
  assert n=3 and private.support_reminder_sweep()=n;
  assert (select count(*) from public.alert_fixture)=1 and (select body from public.alert_fixture) like '%3 customers are%';
  assert private.support_reminder_sweep()=0 and (select count(*) from public.alert_fixture)=1;
  -- Answered in time: nothing to remind about.
  insert into public.support_messages(user_id,body,created_at) values('00000000-0000-4000-8000-0000000000a2','Again',now()-interval '30 minutes');
  insert into public.support_messages(user_id,from_support,body) values('00000000-0000-4000-8000-0000000000a2',true,'Quick reply');
  delete from public.alert_fixture;
  assert private.support_reminder_sweep()=0 and (select count(*) from public.alert_fixture)=0;

  -- Documents: silent until the third, once. Replacing a waiting one is silent. A fix alerts again.
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('restaurant',shop,'commercial_reg'),('restaurant',shop,'tax_card');
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('restaurant',shop,'tax_card');
  assert (select count(*) from public.alert_fixture)=0;
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('restaurant',shop,'food_license');
  assert (select count(*) from public.alert_fixture)=1;
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('restaurant',shop,'food_license');
  assert (select count(*) from public.alert_fixture)=1;
  update public.kyc_documents set status='rejected' where subject_id=shop and doc_type='tax_card';
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('restaurant',shop,'tax_card');
  assert (select count(*) from public.alert_fixture)=2;
  -- Everything approved, then one replaced: there is something to review again.
  update public.kyc_documents set status='approved' where subject_id=shop;
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('restaurant',shop,'tax_card');
  assert (select count(*) from public.alert_fixture)=3;
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('driver',rider,'national_id');
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('driver',rider,'driving_license');
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('driver',rider,'vehicle_reg');
  assert (select count(*) from public.alert_fixture where body like 'A rider''s documents%')=1;

  -- Claims and rider applications, then the hourly ceiling.
  delete from public.alert_fixture;
  insert into public.restaurant_claims default values;
  insert into public.driver_applications(full_name,phone) values('Secret Name','01099999999');
  assert (select count(*) from public.alert_fixture)=2;
  assert not exists(select from public.alert_fixture where body like '%Secret%' or body like '%0109%');
  for i in 1..30 loop insert into public.driver_applications(full_name) values('Flood'); end loop;
  assert (select count(*) from public.driver_applications)=31;
  assert (select count(*) from public.alert_fixture where body like 'New rider%')=20;
  assert (select count(*) from public.alert_fixture where body like '%held for up to an hour%')=1;

  -- Exchange rates: known stale EUR is silent, a new one speaks once, recovery speaks once.
  delete from public.alert_fixture;
  assert public.fx_rates_health_sweep()=1 and (select count(*) from public.alert_fixture)=0;
  update public.fx_rates set stale_after=now()-interval '1 hour' where quote_currency='USD';
  assert public.fx_rates_health_sweep()=2 and public.fx_rates_health_sweep()=2;
  assert (select count(*) from public.alert_fixture)=1;
  update public.fx_rates set stale_after=now()+interval '1 day';
  assert public.fx_rates_health_sweep()=0 and public.fx_rates_health_sweep()=0;
  assert (select count(*) from public.alert_fixture)=2 and exists(select from public.alert_fixture where body like '%up to date again%');

  -- A broken alert must not cost anyone their message, claim, document or application.
  drop function public.ops_alert(text);
  insert into public.support_messages(user_id,body) values('00000000-0000-4000-8000-0000000000a2','Saved anyway');
  insert into public.restaurant_claims default values;
  insert into public.driver_applications(full_name) values('Saved');
  insert into public.kyc_documents(subject_type,subject_id,doc_type) values('driver',gen_random_uuid(),'national_id');
  assert exists(select from private.support_waiting where user_id='00000000-0000-4000-8000-0000000000a2')
    and exists(select from public.support_messages where body='Saved anyway') and (select count(*) from public.restaurant_claims)=2;
end $$;
\echo Team alerts: once each, no personal data, support hours respected, saves never blocked.
rollback;
