-- In one transaction, before reverting 295. Restore the two captured public
-- definitions (stamp_order_commission_pct and loyalty_tier_sweep) before commit.
do $$ begin
  if exists(select from private.founding_agreements) then
    raise exception 'Retain signed agreement records and reconcile before reverting';
  end if;
  if to_regclass('cron.job') is not null then
    perform cron.unschedule('sharmeats-finish-founding-windows');
  end if;
end $$;
drop trigger start_founding_window on public.restaurants;
drop function private.start_founding_window(), private.finish_founding_windows(),
  public.admin_record_founding_agreement(uuid,text), public.admin_founding_recorded();
drop table private.founding_agreements;
