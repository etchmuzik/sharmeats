-- 300_push_receipt_sweep_timeout.sql
--
-- Give the push-receipt poller call 15 s instead of pg_net's 5 s default.
--
-- Every 15 minutes cron runs public.push_receipt_sweep(), which posts to the
-- expo-push-receipts edge function. That function usually starts cold, so it answers
-- in 5 to 9 s even with nothing to check (measured 2026-12-14: 0 tickets awaiting
-- receipts, edge logs 200 at :05 to :10 past each quarter). pg_net gave up at 5 s, so
-- net._http_response recorded nearly every run since 02:45 UTC as "Timeout of 5000 ms
-- reached" while the function itself finished with 200. Nothing was lost, since the
-- poller is idempotent, but the timeouts hid any real failure among them.
--
-- Only the timeout changes. The body is the live one (174, unchanged since), same
-- signature and grants, so CREATE OR REPLACE makes no second overload.

create or replace function public.push_receipt_sweep()
returns bigint
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_base text;
  v_req  bigint;
begin
  select value #>> '{}' into v_base
    from public.platform_settings where key = 'functions_base_url';
  -- No configured base URL means this environment has no edge functions. Returning
  -- quietly rather than raising keeps the cron history clean in local/staging
  -- databases where the poller does not exist.
  if v_base is null or v_base = '' then
    return null;
  end if;

  select net.http_post(
    url                  := v_base || '/expo-push-receipts',
    body                 := '{}'::jsonb,
    headers              := public.push_headers(),
    -- The poller often starts cold and needs 5 to 9 s; pg_net's default is 5 s.
    timeout_milliseconds := 15000
  ) into v_req;

  return v_req;
exception when others then
  -- A failed enqueue must not make the cron job look broken: the poller is
  -- idempotent, so the next run picks up whatever this one missed.
  raise warning 'push_receipt_sweep failed: % (%)', sqlerrm, sqlstate;
  return null;
end;
$function$;

revoke all on function public.push_receipt_sweep() from public, anon, authenticated;
