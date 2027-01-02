begin;
drop function public.resolve_support_case(uuid,text,uuid,text);
grant execute on function public.resolve_support_case(uuid,text,text) to authenticated;
drop function public.cancel_dispatch_order(uuid,public.order_status_type,text);
notify pgrst, 'reload schema';
commit;
