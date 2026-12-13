-- 286: the kitchen nudge keeps paging when the incident sync fails.
--
-- 278 made private.kitchen_nudge_unaccepted call
-- private.sync_order_ops_exceptions() outside any exception handler. One
-- error in that sync (for example a platform setting that no longer casts to
-- an integer) aborted the whole minute job, so no "kitchen hasn't accepted"
-- page went out at all, including for cases opened on earlier ticks. 274's
-- version could never raise.
--
-- Now a failed sync is logged as a warning and the job still pages every case
-- that is already open. The sync itself still runs on its own cron
-- (sharmeats-order-ops-exceptions), whose failures stay visible in cron
-- history. Same signature, owner, grants and schedule.
create or replace function private.kitchen_nudge_unaccepted() returns int
language plpgsql security definer set search_path = '' as $$
begin
  -- Wait for a concurrent sync instead of skipping the case on the same tick.
  perform pg_advisory_xact_lock(hashtextextended('sharmeats:order-ops-exceptions',0));
  begin
    perform private.sync_order_ops_exceptions();
  exception when others then
    raise warning 'Kitchen nudge: incident sync failed (%), paging open cases only', sqlstate;
  end;
  begin
    return private.page_waiting_kitchens(false);
  exception when others then
    raise warning 'Kitchen page sweep failed (%)',sqlstate;
    return 0;
  end;
end $$;
revoke all on function private.kitchen_nudge_unaccepted() from public,anon,authenticated;
comment on function private.kitchen_nudge_unaccepted() is
  'Every minute, reconcile claimable incidents even when the kitchen Telegram feed is disabled, then attempt one initial alert. A failed reconcile never stops paging already-open cases (286).';
