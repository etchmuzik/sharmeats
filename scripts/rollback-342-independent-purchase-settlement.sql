-- Disable 341 intake first. Run atomically before undoing 341. Never restore
-- ordinary merchant payment eligibility for past counter purchases.
set local lock_timeout = '4s';
lock table private.independent_purchases in share mode;
do $$ begin
  if exists(select from private.independent_purchases) then
    raise exception 'INDEPENDENT_PURCHASE_HISTORY_REQUIRES_SETTLEMENT_GUARD';
  end if;
end $$;

do $patch$
declare step record; src text;
begin
  for step in select * from (values
    ('private.merchant_period(date,date)',
     'where not s.own_brand','where not s.own_brand and not s.independent_purchase'),
    ('public.platform_revenue_report(date,date)',
     'and s.merchant_ready','and s.merchant_ready and not s.independent_purchase'),
    ('public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer)',
     '(not s.merchant_ready and not s.own_brand)','(not s.merchant_ready and not s.own_brand and not s.independent_purchase)')
  ) as changes(signature,becomes,was) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if length(src)-length(replace(src,step.was,''))<>length(step.was) then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,step.was,step.becomes);
  end loop;
end $patch$;

drop function public.independent_purchase_report(date,date);
drop view private.settlement_orders;
alter view private.settlement_evidence_297 rename to settlement_orders;
notify pgrst,'reload schema';
