-- Made-up places and people in an empty database. Everything is rolled back.
\set ON_ERROR_STOP on
\set keep_restaurant_fixture 1
\ir 324_edit_delete_restaurants.test.sql
alter table auth.users add column if not exists last_sign_in_at timestamptz;
alter table public.drivers add column if not exists name text, add column if not exists phone text, add column if not exists vehicle public.vehicle_type;
create table auth.sessions(user_id uuid);
\ir ../migrations/328_login_links.sql

do $$ declare
  admin uuid:=current_setting('test.actor')::uuid;
  d uuid:=gen_random_uuid(); login uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid();
  place uuid; f text; r record; n int; log_before bigint; h text:=repeat('a',64);
begin
  select id into place from public.restaurants x where not private.is_removed('restaurant',x.id) limit 1;
  assert place is not null;
  insert into auth.users(id,email) values(login,'01020000001@sharmeats.com'),(stranger,'stranger@example.invalid'),(owner,'owner@example.invalid');
  insert into public.users(id,role) values(login,'driver'),(stranger,'customer'),(owner,'merchant_staff');
  insert into public.drivers(id,profile_id,name,phone,vehicle,is_active) values(d,login,'Fixture Driver','+201020000001','scooter',true);
  insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values(owner,place,'owner');
  insert into auth.sessions values(login),(owner);

  -- Who may call what.
  foreach f in array array['require_login_admin()','admin_begin_login(text,uuid,uuid,text,boolean)','admin_cancel_login_link(uuid)','admin_login_status(text)'] loop
    assert not has_function_privilege('anon','public.'||f,'execute') and has_function_privilege('authenticated','public.'||f,'execute'), f;
  end loop;
  assert not has_function_privilege('anon','public.open_login_link(text)','execute');
  assert not has_function_privilege('authenticated','public.open_login_link(text)','execute');
  assert has_function_privilege('service_role','public.open_login_link(text)','execute');
  assert not has_table_privilege('authenticated','private.login_links','select') and not has_table_privilege('service_role','private.login_links','select');
  foreach f in array array['require_login_admin()',format('admin_begin_login(''driver'',%L,null,%L,false)',d,h),format('admin_cancel_login_link(%L)',login)] loop
    perform set_config('test.aal','aal1',true);
    perform pg_temp.fails('select public.'||f,'MFA_REQUIRED');
    perform set_config('test.aal','aal2',true);
    perform set_config('test.actor',stranger::text,true);
    perform pg_temp.fails('select public.'||f,'NOT_AUTHORIZED');
    perform set_config('test.actor',admin::text,true);
  end loop;
  assert not exists(select from private.login_links);

  -- Only a login that belongs to that driver or restaurant, and never the admin's own.
  perform pg_temp.fails(format('select public.admin_begin_login(''driver'',%L,%L,%L,false)',d,owner,h),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''driver'',%L,null,%L,false)',place,h),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''restaurant'',%L,%L,%L,false)',place,login,h),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''restaurant'',%L,%L,%L,false)',place,admin,h),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''restaurant'',%L,null,%L,false)',place,h),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''other'',%L,%L,%L,false)',d,login,h),'NOT_ELIGIBLE');
  assert (select count(*)=2 from auth.sessions);

  select coalesce(max(id),0) into log_before from private.admin_record_log;
  assert public.admin_begin_login('driver',d,null,h,true)=login;
  assert not exists(select from auth.sessions where user_id=login) and exists(select from auth.sessions where user_id=owner);
  select * into r from public.admin_login_status('driver') s where s.record_id=d;
  assert r.link_state='sent' and r.signed_in_at is null and r.link_expires_at between now()+interval '2 days 23 hours' and now()+interval '3 days 1 hour';
  assert not exists(select from public.open_login_link(repeat('b',64)));
  select * into r from public.open_login_link(h);
  assert r.profile_id=login and r.kind='driver' and r.display_name='Fixture Driver' and r.login='01020000001@sharmeats.com';
  n:=1;
  while exists(select from public.open_login_link(h)) loop n:=n+1; end loop;
  assert n=5, 'five openings in all, not '||n;
  assert (select link_state='expired' from public.admin_login_status('driver') s where s.record_id=d);

  -- A newer link ends the older one. So does showing the password on the spot.
  perform public.admin_begin_login('driver',d,login,repeat('c',64),false);
  perform public.admin_begin_login('driver',d,login,repeat('d',64),false);
  assert not exists(select from public.open_login_link(repeat('c',64)));
  assert exists(select from public.open_login_link(repeat('d',64)));
  assert (select link_state='opened' from public.admin_login_status('driver') s where s.record_id=d);
  perform public.admin_begin_login('driver',d,login,null,false);
  assert not exists(select from public.open_login_link(repeat('d',64)));
  -- An old sign-in doesn't end a new link. A new one does.
  update auth.users set last_sign_in_at=now()-interval '1 day' where id=login;
  perform public.admin_begin_login('driver',d,login,repeat('e',64),false);
  assert exists(select from public.open_login_link(repeat('e',64)));
  update auth.users set last_sign_in_at=clock_timestamp() where id=login;
  assert not exists(select from public.open_login_link(repeat('e',64)));
  assert (select link_state='used' from public.admin_login_status('driver') s where s.record_id=d);
  update auth.users set last_sign_in_at=null where id=login;
  -- Cancelled, expired, switched off, blocked, deleted.
  assert public.admin_cancel_login_link(login) and not public.admin_cancel_login_link(login);
  perform public.admin_begin_login('driver',d,login,repeat('f',64),false);
  update private.login_links set expires_at=now() where ended_at is null;
  assert not exists(select from public.open_login_link(repeat('f',64)));
  update private.login_links set expires_at=now()+interval '1 day' where ended_at is null;
  update public.drivers set is_active=false where id=d;
  assert not exists(select from public.open_login_link(repeat('f',64)));
  update public.drivers set is_active=true where id=d;
  update public.users set is_blocked=true where id=login;
  assert not exists(select from public.open_login_link(repeat('f',64)));
  update public.users set is_blocked=false where id=login;
  assert exists(select from public.open_login_link(repeat('f',64)));
  delete from public.drivers where id=d;
  assert not exists(select from public.open_login_link(repeat('f',64)));

  -- A restaurant's link names the restaurant and ends with the person's access.
  perform public.admin_begin_login('restaurant',place,owner,repeat('1',64),false);
  select * into r from public.open_login_link(repeat('1',64));
  assert r.kind='restaurant' and r.profile_id=owner and r.display_name=(select name from public.restaurants where id=place);
  delete from public.merchant_staff where profile_id=owner;
  assert not exists(select from public.open_login_link(repeat('1',64)));

  -- The log says what happened to whom, without a secret or a personal detail.
  assert (select array_agg(distinct action order by action)=array['login_cancelled','login_link','login_made','login_shown'] from private.admin_record_log where id>log_before);
  assert exists(select from private.admin_record_log where id>log_before and kind='restaurant_login' and record_id=owner);
  assert not exists(select from private.admin_record_log l where l.id>log_before and l::text ~ '(Fixture|@|0102|aaaa)');
end $$;
\echo Private login links: who, once, how long and what ends them passed.
rollback;
