-- Retain committed receipts for a safe re-apply. Reconcile outstanding client
-- requests before returning operators to the legacy client without retry IDs.
begin;
drop function public.admin_issue_credit_once(uuid,uuid,uuid,integer,text,uuid,text);
grant execute on function public.admin_issue_credit(uuid,integer,text,uuid,text) to authenticated;
notify pgrst, 'reload schema';
commit;
