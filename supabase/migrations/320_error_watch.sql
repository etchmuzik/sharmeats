-- Watch for errors all the time (Etch, Dec 30).
--
-- 1. App and dashboard errors: every 5 minutes the error-watch edge function
--    reads Sentry and hands over the serious ones. One Telegram line per
--    problem per day, in the "Check now" message.
-- 2. Sign-in codes: a line when someone asked for a WhatsApp code and never
--    entered it. Urgent when nobody has got in since two people tried.
-- 3. Scheduled jobs that keep failing.
-- 4. The other direction: outside_watch_ping() is what a watcher OUTSIDE this
--    database asks, through the outside-check edge function: are the scheduled
--    jobs running, and does Telegram accept our alerts? The database speaks up
--    when the outside watcher itself goes quiet.
--
-- Lines never carry a person's name, phone, account or message text.
-- Off switch: platform_settings.error_watch_enabled = false.
set local lock_timeout = '3s';

create table private.app_error_alerts(
  issue text primary key check (length(issue) between 1 and 80),
  people integer not null,
  alerted_at timestamptz not null default now()
);
create table private.signin_code_misses(
  user_id uuid primary key,
  asked_at timestamptz not null
);
-- One row per thing being watched: when it was last well, and whether Telegram was told.
create table private.watch_state(
  name text primary key,
  ok_at timestamptz not null default now(),
  alerted_at timestamptz
);
alter table private.app_error_alerts enable row level security;
alter table private.signin_code_misses enable row level security;
alter table private.watch_state enable row level security;
revoke all on private.app_error_alerts, private.signin_code_misses, private.watch_state from public, anon, authenticated;

create function private.error_watch_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select from public.platform_settings where key = 'error_watch_enabled' and value = 'false'::jsonb)
$$;

-- 1. App and dashboard errors ------------------------------------------------
create function private.tick_error_watch() returns void
language plpgsql security definer set search_path = '' as $$
declare endpoint text; secret text;
begin
  if not private.error_watch_on() then return; end if;
  select value #>> '{}' into endpoint from public.platform_settings where key = 'functions_base_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'push_internal_secret' limit 1;
  if nullif(endpoint, '') is null or nullif(secret, '') is null then return; end if;
  perform net.http_post(url := rtrim(endpoint, '/') || '/error-watch', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', secret),
    timeout_milliseconds := 25000);
end $$;

-- p_errors: [{"issue": "SHARMEATS-CUSTOMER-N", "people": 2, "line": "..."}], or
-- null when Sentry could not be read.
create function public.error_watch_report(p_errors jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare e record; told integer := 0; w private.watch_state;
begin
  insert into private.watch_state(name) values ('sentry') on conflict do nothing;
  select * into w from private.watch_state where name = 'sentry' for update;
  if p_errors is null then
    if w.alerted_at is null and w.ok_at < now() - interval '30 minutes' then
      perform private.team_alert('errors', '🐞 App errors can''t be read from Sentry since '
        || to_char(w.ok_at at time zone 'Africa/Cairo', 'HH24:MI') || '. Its access key may have expired');
      update private.watch_state set alerted_at = now() where name = 'sentry';
    end if;
    return 0;
  end if;
  update private.watch_state set ok_at = now(), alerted_at = null where name = 'sentry';
  for e in select * from jsonb_to_recordset(p_errors) as x(issue text, people integer, line text) limit 100 loop
    continue when nullif(e.issue, '') is null or nullif(e.line, '') is null;
    -- Again only a day later, or when it reaches many more people.
    insert into private.app_error_alerts as a(issue, people) values (left(e.issue, 80), coalesce(e.people, 0))
      on conflict (issue) do update set people = excluded.people, alerted_at = now()
      where a.alerted_at < now() - interval '24 hours'
         or (excluded.people >= 4 and excluded.people >= a.people * 2);
    if found then
      perform private.team_alert('errors', left(e.line, 300));
      told := told + 1;
    end if;
  end loop;
  delete from private.app_error_alerts where alerted_at < now() - interval '60 days';
  return told;
end $$;

-- 2. Sign-in codes nobody entered --------------------------------------------
create function private.missed_signin_codes(p_since timestamptz) returns table(user_id uuid, asked_at timestamptz)
language sql stable security definer set search_path = '' as $$
  -- A guest linking a number (phone_change), or a returning number (confirmation).
  select u.id, a.asked_at from auth.users u
    cross join lateral (select
      case when coalesce(u.phone_change, '') <> '' then u.phone_change else u.phone end as number,
      case when coalesce(u.phone_change, '') <> '' then u.phone_change_sent_at else u.confirmation_sent_at end as asked_at) a
   where nullif(a.number, '') is not null
     and a.asked_at > p_since and a.asked_at < now() - interval '20 minutes'
     and (coalesce(u.phone_change, '') <> '' or coalesce(u.last_sign_in_at, '-infinity') < a.asked_at)
     -- The same number may have got in through its existing account.
     and not exists (select from auth.users v where v.phone = a.number and v.last_sign_in_at >= a.asked_at)
$$;

create function private.signin_code_sweep() returns integer
language plpgsql security definer set search_path = '' as $$
declare fresh integer; in_a_row integer; last_in timestamptz;
begin
  if not private.error_watch_on() then return 0; end if;
  with told as (
    insert into private.signin_code_misses as m(user_id, asked_at)
      select * from private.missed_signin_codes(now() - interval '24 hours')
      on conflict (user_id) do update set asked_at = excluded.asked_at
      where excluded.asked_at > m.asked_at + interval '24 hours'
      returning 1)
  select count(*) into fresh from told;
  if fresh = 0 then return 0; end if;
  select max(last_sign_in_at) into last_in from auth.users where nullif(phone, '') is not null and phone_confirmed_at is not null;
  select count(*) into in_a_row from private.missed_signin_codes(greatest(coalesce(last_in, '-infinity'), now() - interval '7 days'));
  if in_a_row >= 2 then
    perform private.team_alert('signin', '🔑 Sign-in codes may not be arriving: the last ' || in_a_row
      || ' people who asked for a WhatsApp code never entered it. Check Kapso');
  else
    perform private.feed('🔑 ' || case when fresh = 1 then 'Someone' else fresh || ' people' end
      || ' asked for a sign-in code over 20 minutes ago and never entered it');
  end if;
  return fresh;
end $$;

-- 3. Scheduled jobs ----------------------------------------------------------
create function private.job_failure_sweep() returns integer
language plpgsql security definer set search_path = '' as $$
declare j record; told integer := 0;
begin
  if not private.error_watch_on() or to_regclass('cron.job_run_details') is null then return 0; end if;
  for j in execute $q$
    select 'job:' || c.jobname as name, c.jobname from cron.job c join cron.job_run_details d using (jobid)
     where d.start_time > now() - interval '15 minutes'
     group by c.jobname
    -- A frequent job may fail once. Three times in a row of its last runs, or a
    -- daily job's only run, is a problem.
    having (array_agg(d.status order by d.runid desc) filter (where d.status in ('failed', 'succeeded')))[1:3]
           <@ array['failed']
       and count(*) filter (where d.status = 'failed') >= least(3, count(*))
       and count(*) filter (where d.status = 'failed') > 0 $q$
  loop
    insert into private.watch_state as w(name, alerted_at) values (j.name, now())
      on conflict (name) do update set alerted_at = now()
      where w.alerted_at is null or w.alerted_at < now() - interval '24 hours';
    if found then
      -- Straight out: the job that sends the feed may be the one failing.
      perform public.ops_alert('🔴 A scheduled job keeps failing: ' || j.jobname);
      told := told + 1;
    end if;
  end loop;
  return told;
end $$;

-- 4. Watched from outside ----------------------------------------------------
create function public.outside_watch_ping(p_from text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare jobs boolean := true; alerts boolean;
begin
  if p_from in ('sentry', 'github') then
    insert into private.watch_state as w(name) values ('outside:' || p_from)
      on conflict (name) do update set ok_at = now(), alerted_at = null
      where w.ok_at < now() - interval '50 seconds' or w.alerted_at is not null;
  end if;
  if to_regclass('cron.job_run_details') is not null then
    execute 'select coalesce((select start_time from cron.job_run_details order by runid desc limit 1) > now() - interval ''5 minutes'', false)' into jobs;
  end if;
  -- One refusal can be a blip; the feed tries three times.
  select count(*) < 3 or bool_or(l.ok) into alerts
    from (select d.ok from public.ops_alert_deliveries d where d.ok is not null order by d.id desc limit 3) l;
  return jsonb_build_object('database', true, 'jobs', jobs, 'alerts', alerts);
end $$;

create function private.outside_silence_sweep() returns integer
language plpgsql security definer set search_path = '' as $$
declare w record; told integer := 0;
begin
  if not private.error_watch_on() then return 0; end if;
  for w in update private.watch_state set alerted_at = now()
      where alerted_at is null
        and ((name = 'outside:sentry' and ok_at < now() - interval '1 hour')
          -- GitHub starts scheduled runs late, sometimes by hours.
          or (name = 'outside:github' and ok_at < now() - interval '24 hours'))
      returning name
  loop
    perform private.team_alert('outside', '🛰️ The outside check from ' || case w.name when 'outside:sentry' then 'Sentry' else 'GitHub' end
      || ' has gone quiet, so nobody outside would notice if the database stopped');
    told := told + 1;
  end loop;
  return told;
end $$;

-- Each part on its own, so one that breaks does not stop the others.
create function private.watch_sweep() returns void
language plpgsql security definer set search_path = '' as $$
begin
  begin perform private.tick_error_watch(); exception when others then raise warning 'error watch failed: %', sqlstate; end;
  begin perform private.signin_code_sweep(); exception when others then raise warning 'sign-in watch failed: %', sqlstate; end;
  begin perform private.job_failure_sweep(); exception when others then raise warning 'job watch failed: %', sqlstate; end;
  begin perform private.outside_silence_sweep(); exception when others then raise warning 'outside watch failed: %', sqlstate; end;
end $$;

revoke all on function private.error_watch_on() from public, anon, authenticated;
revoke all on function private.tick_error_watch() from public, anon, authenticated;
revoke all on function public.error_watch_report(jsonb) from public, anon, authenticated;
grant execute on function public.error_watch_report(jsonb) to service_role;
revoke all on function private.missed_signin_codes(timestamptz) from public, anon, authenticated;
revoke all on function private.signin_code_sweep() from public, anon, authenticated;
revoke all on function private.job_failure_sweep() from public, anon, authenticated;
revoke all on function private.outside_silence_sweep() from public, anon, authenticated;
revoke all on function private.watch_sweep() from public, anon, authenticated;
revoke all on function public.outside_watch_ping(text) from public, anon, authenticated;
grant execute on function public.outside_watch_ping(text) to service_role;

-- People who gave up before today are not news.
insert into private.signin_code_misses select * from private.missed_signin_codes(now() - interval '24 hours');

do $$ begin
  if exists (select from pg_namespace where nspname = 'cron') then
    perform cron.schedule('sharmeats-watch', '*/5 * * * *', 'select private.watch_sweep();');
  end if;
end $$;
