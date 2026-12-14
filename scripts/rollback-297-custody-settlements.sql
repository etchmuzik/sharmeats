-- Use BEFORE first v2 activity only. In one transaction, restore the following
-- pre-release definitions and associated comments from the verified backup,
-- then run this file before committing. Use ON_ERROR_STOP.
-- public.record_cash_entry_once, public.mark_cod_collected,
-- public.record_driver_cash_refund, public.generate_settlements,
-- public.generate_driver_settlements, public.driver_settlement_sweep,
-- public.settlement_sweep, public.finalize_settlement, public.finalize_driver_settlement,
-- public.mark_driver_settlement_paid, public.mark_settlement_paid,
-- public.delivery_cash_report, public.platform_revenue_report.
-- If records exist, preserve them and pause the UI/cron writers for a forward
-- correction. Never drop any statement or receipt to make this rollback pass.
lock table public.driver_settlements,public.restaurant_settlements,private.settlement_receipts in access exclusive mode;
do $$
declare j record;
begin
  if exists(select from private.settlement_receipts)
    or exists(select from public.driver_settlements where accounting_version is not null)
    or exists(select from public.restaurant_settlements where accounting_version is not null)
    then raise exception 'PRESERVE_V2_STATEMENTS_AND_RECEIPTS'; end if;
  if exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname in (
      'record_cash_entry_once','mark_cod_collected','record_driver_cash_refund','generate_settlements',
      'generate_driver_settlements','driver_settlement_sweep','settlement_sweep','finalize_settlement',
      'finalize_driver_settlement','mark_driver_settlement_paid','mark_settlement_paid',
      'delivery_cash_report','platform_revenue_report')
    and p.prosrc ~ 'private\.(build_statements|cairo_sunday|settlement_orders|settlement_receipts)|public\.record_settlement_payment|EXCEEDS_DRIVER_CASH|COD_CUSTODY_REVIEW_REQUIRED|INVALID_AMOUNT_OR_REQUEST'
    ) or exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname in ('finalize_settlement','finalize_driver_settlement')
        and p.prosrc like '%private.require_delivery_admin%')
    then raise exception 'RESTORE_PREVIOUS_DEFINITIONS_FIRST'; end if;
  if to_regclass('cron.job') is null then return; end if;
  for j in select jobid,jobname,command,schedule from cron.job
    where jobname in ('sharmeats-weekly-settlement','sharmeats-weekly-driver-settlement') and active
  loop
    if j.jobname='sharmeats-weekly-settlement' and j.command='select public.settlement_sweep();'
       and j.schedule='0 3 * * 0' then
      perform cron.alter_job(j.jobid,schedule:='0 3 * * 1');
    elsif j.jobname='sharmeats-weekly-driver-settlement' and j.command='select public.driver_settlement_sweep();'
       and j.schedule='5 3 * * 0' then
      perform cron.alter_job(j.jobid,schedule:='5 3 * * 1');
    else raise exception 'UNREVIEWED_SETTLEMENT_CRON %',j.jobname; end if;
  end loop;
end $$;
drop trigger guard_driver_statement on public.driver_settlements;
drop trigger guard_merchant_statement on public.restaurant_settlements;
drop function public.record_settlement_payment(text,uuid,integer,text,text),private.guard_settlement_change(),
  private.build_statements(text,date,date),private.cairo_sunday(timestamptz),
  private.driver_period(date,date),private.merchant_period(date,date);
drop view private.settlement_orders;
drop table private.settlement_receipts,private.settlement_cutover;
alter table public.driver_settlements
  drop constraint driver_custody_identity,
  drop column accounting_version,drop column review_required,drop column paid_amount_egp,
  drop column opening_cash_egp,drop column handed_in_egp,drop column cash_refunded_egp,
  drop column cash_adjusted_egp,drop column closing_cash_egp;
alter table public.restaurant_settlements
  drop constraint merchant_receipt_limit,
  drop column accounting_version,drop column review_required,drop column paid_amount_egp,
  drop column driver_cod_sales_egp,drop column self_cod_sales_egp;
grant execute on function public.record_cash_handin(uuid,integer,text,text) to authenticated;
-- Restore the pre-release table comments on public.driver_settlements and
-- public.restaurant_settlements with the same backup.
notify pgrst,'reload schema';
