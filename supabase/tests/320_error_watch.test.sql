\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
do $$ declare r text; begin
  foreach r in array array['anon','authenticated','service_role'] loop
    if not exists(select from pg_roles where rolname=r) then execute 'create role '||r; end if;
  end loop;
end $$;
create schema if not exists auth; create schema if not exists private; create schema if not exists cron;
create schema if not exists net; create schema if not exists vault;
create table public.platform_settings(key text primary key, value jsonb);
create table public.ops_alert_deliveries(id bigint generated always as identity, alert_text text, ok boolean, created_at timestamptz default now());
create function public.ops_alert(text) returns void language sql as $$ insert into public.ops_alert_deliveries(alert_text) values($1) $$;
create table private.lines(urgent boolean, line text);
create function private.team_alert(text,text) returns void language sql as $$ insert into private.lines values(true,$2) $$;
create function private.feed(p_line text, p_page text default '', p_urgent boolean default false) returns void language sql as $$ insert into private.lines values(p_urgent,p_line) $$;
create table vault.decrypted_secrets(name text, decrypted_secret text);
create table net.calls(url text, headers jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 5000) returns bigint
language sql as $$ insert into net.calls values($1,$4); select 1::bigint $$;
create table cron.job(jobid bigint primary key, jobname text);
create table cron.job_run_details(jobid bigint, runid bigint generated always as identity, status text, start_time timestamptz default clock_timestamp());
create function cron.schedule(text,text,text) returns bigint language sql as $$ insert into cron.job values(99,$1) returning jobid $$;
create table auth.users(id uuid primary key default gen_random_uuid(), phone text, phone_change text default '', phone_change_sent_at timestamptz,
  confirmation_sent_at timestamptz, phone_confirmed_at timestamptz, last_sign_in_at timestamptz);
-- Gave up before the watch existed: not news.
insert into auth.users(phone_change,phone_change_sent_at) values('201000000001',now()-interval '5 hours');
\ir ../migrations/320_error_watch.sql

do $$
declare n int; j jsonb;
begin
  assert not has_table_privilege('authenticated','private.app_error_alerts','select,insert,update,delete');
  assert not has_table_privilege('anon','private.signin_code_misses','select,insert,update,delete');
  assert not has_function_privilege('anon','public.error_watch_report(jsonb)','execute');
  assert not has_function_privilege('authenticated','public.error_watch_report(jsonb)','execute');
  assert has_function_privilege('service_role','public.error_watch_report(jsonb)','execute');
  assert not has_function_privilege('anon','public.outside_watch_ping(text)','execute');
  assert not has_function_privilege('authenticated','private.watch_sweep()','execute');

  -- The reader is only called when it can be.
  perform private.tick_error_watch(); assert (select count(*) from net.calls)=0;
  insert into public.platform_settings values('functions_base_url','"https://x.test/functions/v1/"'); insert into vault.decrypted_secrets values('push_internal_secret','s');
  perform private.tick_error_watch(); assert (select url from net.calls)='https://x.test/functions/v1/error-watch';

  -- One line per problem per day; again when it spreads or a day later.
  assert public.error_watch_report('[{"issue":"A-1","people":2,"line":"one"},{"issue":"","people":1,"line":"x"}]')=1;
  assert public.error_watch_report('[{"issue":"A-1","people":3,"line":"one"}]')=0;
  assert public.error_watch_report('[{"issue":"A-1","people":4,"line":"one, wider"}]')=1;
  assert public.error_watch_report('[{"issue":"A-1","people":5,"line":"one"}]')=0;
  update private.app_error_alerts set alerted_at=now()-interval '25 hours';
  assert public.error_watch_report('[{"issue":"A-1","people":1,"line":"one"}]')=1;
  assert (select count(*) from private.lines where urgent)=3;

  -- Sentry can't be read: said once, after half an hour, and it starts fresh.
  delete from private.lines;
  perform public.error_watch_report(null); assert (select count(*) from private.lines)=0;
  update private.watch_state set ok_at=now()-interval '31 minutes' where name='sentry';
  perform public.error_watch_report(null); perform public.error_watch_report(null);
  assert (select count(*) from private.lines where line like '%can''t be read%')=1;
  perform public.error_watch_report('[]'); assert (select alerted_at is null from private.watch_state where name='sentry');

  -- Sign-in codes.
  delete from private.lines;
  assert private.signin_code_sweep()=0, 'old ones are not news';
  delete from auth.users;
  insert into auth.users(phone_change,phone_change_sent_at) values('201000000002',now()-interval '5 minutes');
  assert private.signin_code_sweep()=0, 'still time to enter it';
  update auth.users set phone_change_sent_at=now()-interval '30 minutes';
  assert private.signin_code_sweep()=1; assert private.signin_code_sweep()=0;
  assert (select count(*) from private.lines where not urgent and line like '%Someone asked%')=1;
  -- Got in, by linking, by an existing account, and after a first miss.
  insert into auth.users(phone,phone_change_sent_at,phone_confirmed_at,last_sign_in_at) values('201000000003',now()-interval '29 minutes',now()-interval '28 minutes',now()-interval '28 minutes');
  insert into auth.users(phone,confirmation_sent_at,phone_confirmed_at,last_sign_in_at) values('201000000004',now()-interval '29 minutes',now()-interval '9 days',now()-interval '28 minutes');
  insert into auth.users(phone_change,phone_change_sent_at) values('201000000004',now()-interval '30 minutes');
  assert private.signin_code_sweep()=0;
  -- Two people in a row since the last one who got in.
  insert into auth.users(phone_change,phone_change_sent_at) values('201000000005',now()-interval '25 minutes');
  assert private.signin_code_sweep()=1; assert not exists(select from private.lines where urgent);
  insert into auth.users(phone_change,phone_change_sent_at) values('201000000006',now()-interval '22 minutes');
  assert private.signin_code_sweep()=1; assert (select count(*) from private.lines where urgent and line like '%last 2 people%')=1;
  assert not exists(select from private.lines where line ~ '2010');

  -- Jobs: one failure is a blip, three in a row or a daily job's only run is not.
  insert into cron.job values(1,'busy'),(2,'daily'),(3,'fine');
  insert into cron.job_run_details(jobid,status) values(1,'succeeded'),(1,'failed'),(3,'succeeded'),(3,'failed'),(3,'succeeded');
  assert private.job_failure_sweep()=0;
  insert into cron.job_run_details(jobid,status) values(1,'failed'),(1,'failed'),(1,'running'),(2,'failed');
  assert private.job_failure_sweep()=2; assert private.job_failure_sweep()=0;
  assert (select count(*) from public.ops_alert_deliveries where alert_text like '%keeps failing: %')=2;

  -- From outside.
  j := public.outside_watch_ping('sentry');
  assert j='{"database":true,"jobs":true,"alerts":true}', j::text;
  update public.ops_alert_deliveries set ok=false; assert (public.outside_watch_ping()->>'alerts')::boolean, 'two refusals can be a blip';
  insert into public.ops_alert_deliveries(ok) values(false);
  j := public.outside_watch_ping('sentry');
  assert not (j->>'alerts')::boolean;
  update cron.job_run_details set start_time=now()-interval '6 minutes';
  assert not (public.outside_watch_ping()->>'jobs')::boolean;
  perform public.outside_watch_ping('anything'); assert (select count(*) from private.watch_state where name like 'outside:%')=1;
  assert private.outside_silence_sweep()=0;
  update private.watch_state set ok_at=now()-interval '2 hours' where name='outside:sentry';
  assert private.outside_silence_sweep()=1; assert private.outside_silence_sweep()=0;
  perform public.outside_watch_ping('sentry'); assert (select alerted_at is null from private.watch_state where name='outside:sentry');

  -- One broken part leaves the others working, and the off switch.
  drop table vault.decrypted_secrets; delete from private.watch_state where name like 'job:%';
  update cron.job_run_details set start_time=now(); n := (select count(*) from public.ops_alert_deliveries);
  perform private.watch_sweep(); assert (select count(*) from public.ops_alert_deliveries)=n+2;
  insert into public.platform_settings values('error_watch_enabled','false'); delete from private.watch_state;
  perform private.watch_sweep(); assert (select count(*) from public.ops_alert_deliveries)=n+2;
end $$;
\echo Error watch: serious problems once, codes nobody entered, failing jobs, and watched from outside.
rollback;
