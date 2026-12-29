-- Disposable local database only. No real users, network requests or remote sessions.
\set ON_ERROR_STOP on
\set keep_mfa_authority_fixture 1
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
alter table auth.users add column is_anonymous boolean default false;
\ir ../migrations/224_home_kitchens_and_private_chefs.sql
\ir ../migrations/307_chef_hours.sql

\ir 307_chef_hours.test.sql

-- Two real sessions. A previously valid acceptance must wait while the chef
-- is closing, then see the committed change before confirming the quote.
create extension if not exists dblink;
set plpgsql.check_asserts = on;
create temp table hours_race as select gen_random_uuid() cook, gen_random_uuid() buyer,
  gen_random_uuid() provider, gen_random_uuid() job;
insert into auth.users(id,is_anonymous) select cook,false from hours_race union all select buyer,false from hours_race;
insert into public.users(id,role) select cook,'customer' from hours_race;
insert into public.users(id,role) select buyer,'customer' from hours_race;
insert into private.kitchen_providers(id,owner_id,name,area,bio,offers_meals,offers_chef,status)
  select provider,cook,'Test chef','Test area','',false,true,'approved' from hours_race;
insert into private.kitchen_chef_hours(provider_id,weekly,overrides)
  select provider,to_jsonb(array_fill('[{"start":0,"end":1440}]'::jsonb,array[7])),'[]' from hours_race;
insert into private.kitchen_bookings(id,request_digest,customer_id,provider_id,kind,title,status,
    service_at,hours,guests,location,details,total_egp,quote_details)
  select job,'test',buyer,provider,'chef','Dinner','quoted',now()+interval '2 days',2,4,'Test address','',800,'Menu'
  from hours_race;
do $race$
declare
  f hours_race; editor int; customer int; deadline timestamptz;
  dsn text:=format('dbname=%L user=%L host=%L port=%L',current_database(),current_user,
    split_part(current_setting('unix_socket_directories'),',',1),current_setting('port'));
begin
  select * into strict f from hours_race;
  perform dblink_connect('cook',dsn),dblink_connect('buyer',dsn);
  select pid into editor from dblink('cook','select pg_backend_pid()') as p(pid int);
  select pid into customer from dblink('buyer','select pg_backend_pid()') as p(pid int);
  perform dblink_exec('cook','begin');
  perform dblink_exec('cook','set local role authenticated');
  perform dblink_exec('cook',format('set local "request.jwt.claims" = %L',jsonb_build_object('sub',f.cook)));
  perform dblink_exec('buyer','set role authenticated');
  perform dblink_exec('buyer',format('set "request.jwt.claims" = %L',jsonb_build_object('sub',f.buyer)));
  perform result from dblink('cook',$q$select public.kitchen_save_chef_hours('[[],[],[],[],[],[],[]]','[]',1)$q$)
    as t(result jsonb);
  assert dblink_send_query('buyer',format('select public.kitchen_booking_action(%L,%L)',f.job,'accept_quote'))=1;
  deadline:=clock_timestamp()+interval '10 seconds';
  loop
    exit when editor=any(pg_blocking_pids(customer));
    if clock_timestamp()>deadline then raise exception 'Acceptance did not wait for hours edit'; end if;
    perform pg_sleep(0.02);
  end loop;
  perform dblink_exec('cook','commit');
  perform id from dblink_get_result('buyer',false) as t(id uuid);
  assert position('CHEF_TIME_UNAVAILABLE' in dblink_error_message('buyer'))>0, dblink_error_message('buyer');
  assert (select status='quoted' from private.kitchen_bookings where id=f.job);
  perform dblink_disconnect('cook'),dblink_disconnect('buyer');
end;
$race$;
