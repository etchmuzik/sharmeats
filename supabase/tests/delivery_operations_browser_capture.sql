-- Included by the local journey before ROLLBACK. Report values come from the
-- same public RPCs the browser uses. Only synthetic login metadata is replayed.
create function pg_temp.browser_reports(company uuid, driver uuid, grain text) returns jsonb
language sql stable as $$
  with bounds as (select (current_date-6)::timestamptz as start_at,(current_date+1)::timestamptz as end_at)
  select jsonb_build_object(
    'role', public.auth_role(), 'access', public.my_ops_access(), 'company', company, 'driver', driver, 'grain', grain,
    'start', b.start_at,'end',b.end_at,
    'report', public.delivery_operations_report(b.start_at,b.end_at,grain,company,driver),
    'deliveries', (select coalesce(jsonb_agg(to_jsonb(d)),'[]') from
       public.delivery_operations_deliveries(b.start_at,b.end_at,company,driver,26,0) d),
    'cash', case when public.auth_role()='admin' then public.delivery_cash_report(b.start_at,b.end_at,company,driver,'period',0) end
  ) from bounds b;
$$;
select jsonb_build_array(pg_temp.browser_reports(null,null,'day'),
                         pg_temp.browser_reports(:'south',null,'day'),
                         pg_temp.browser_reports(:'south',:'last_driver','day'),
                         pg_temp.browser_reports(:'south',:'last_driver','week')) as admin_views \gset
select pg_temp.sign_in(:'dispatcher','aal2');
select pg_temp.browser_reports(null,null,'day') as dispatcher_view \gset
update private.platform_operator_capabilities set capability='view_analytics'
 where user_id=:'dispatcher' and capability='dispatch_orders';
select pg_temp.browser_reports(null,null,'day') as analytics_view \gset
delete from private.platform_operator_capabilities where user_id=:'dispatcher';
select public.my_ops_access() as denied_access \gset
select 'DELIVERY_BROWSER_FIXTURE ' || jsonb_build_object(
  'now',now(),'admin',:'admin','dispatcher',:'dispatcher','company',:'south','driver',:'last_driver',
  'cod',:'cod','analytics',:'analytics_view'::jsonb,'denied',:'denied_access'::jsonb,
  'views',:'admin_views'::jsonb || jsonb_build_array(:'dispatcher_view'::jsonb))::text;
