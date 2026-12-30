-- Run under an authorized operator account. Counts only. No applicant or order identifiers.
begin read only;
set local statement_timeout = '10s';
select
  statement_timestamp() as checked_at,
  (select count(*) from public.restaurants where onboarding_status='submitted') restaurants_submitted,
  (select count(*) from public.restaurant_claims where status='pending') claims_pending,
  (select count(*) from public.driver_applications where status='new') riders_new,
  (select count(*) from public.driver_applications where status='contacted') riders_contacted,
  (select count(*) from public.driver_applications where status='needs_info') riders_need_info,
  (select count(*) from private.kitchen_providers where status='pending' and offers_meals) cooks_pending,
  (select count(*) from private.kitchen_providers where status='pending' and offers_chef) chefs_pending,
  (select count(*) from private.kitchen_providers where status='pending') kitchen_applicants,
  (select count(*) from private.support_waiting) waiting_for_support,
  (select count(*) from private.activity_feed where sent_at is null and created_at < now()-interval '10 minutes') feed_waiting_10m,
  (select count(*) from public.ops_alert_deliveries where ok=false and created_at>now()-interval '1 hour') alert_failures_1h,
  (select max(ok_at) from private.watch_state where name='sentry') last_app_error_check,
  (select max(ok_at) from private.watch_state where name='outside:sentry') last_uptime_check,
  (select count(*) from private.missed_signin_codes(now()-interval '24 hours')) uncompleted_codes_24h,
  (select count(*) from public.restaurants where is_active and is_open and fulfillment_type='platform') platform_venues_open,
  (select count(*) from public.drivers where is_active and is_verified and status='online') online_verified_drivers,
  (select count(*) from public.orders where fulfillment_type='platform' and status='ready' and assigned_driver_id is null) ready_without_driver,
  (select count(*) from cron.job_run_details d join cron.job j using(jobid)
    where j.jobname='sharmeats-dispatch-sweep' and d.status='succeeded' and d.start_time>now()-interval '10 minutes') dispatch_sweeps_10m;
commit;
