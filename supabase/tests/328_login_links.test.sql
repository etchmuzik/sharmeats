-- Made-up places and people in an empty database. Everything is rolled back.
\set ON_ERROR_STOP on
\set keep_restaurant_fixture 1
\ir 324_edit_delete_restaurants.test.sql
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
alter table auth.users add column if not exists last_sign_in_at timestamptz, add column if not exists encrypted_password text, add column if not exists updated_at timestamptz;
alter table public.drivers add column if not exists name text, add column if not exists phone text, add column if not exists vehicle public.vehicle_type;
create table auth.sessions(user_id uuid);
\ir ../migrations/328_login_links.sql
-- What partner-start does with a link's secret, and whether a password works.
create function pg_temp.proof(p text) returns text language sql as $$ select encode(sha256(convert_to(p,'UTF8')),'hex') $$;
create function pg_temp.works(p_user uuid, p text) returns boolean language sql as
  $$ select coalesce(encrypted_password=extensions.crypt(p,encrypted_password),false) from auth.users where id=p_user $$;
create function pg_temp.opens(p text) returns boolean language sql as $$ select exists(select from public.open_login_link(pg_temp.proof(p))) $$;
create function pg_temp.make(p_kind text, p_record uuid, p_who uuid, p_link boolean) returns text language sql as
  $$ select secret from public.admin_begin_login(p_kind,p_record,p_who,p_link,false) $$;

do $$ declare
  admin uuid:=current_setting('test.actor')::uuid;
  d uuid:=gen_random_uuid(); login uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid(); owner uuid:=gen_random_uuid();
  place uuid; f text; r record; n int; log_before bigint; a text; b text; seen text;
begin
  select id into place from public.restaurants x where not private.is_removed('restaurant',x.id) limit 1;
  assert place is not null;
  insert into auth.users(id,email) values(login,'01020000001@sharmeats.com'),(stranger,'stranger@example.invalid'),(owner,'owner@example.invalid');
  insert into public.users(id,role) values(login,'driver'),(stranger,'customer'),(owner,'merchant_staff');
  insert into public.drivers(id,profile_id,name,phone,vehicle,is_active) values(d,login,'Fixture Driver','+201020000001','scooter',true);
  insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values(owner,place,'owner');
  insert into auth.sessions values(login),(owner);

  -- Who may call what.
  foreach f in array array['require_login_admin()','admin_begin_login(text,uuid,uuid,boolean,boolean)','admin_cancel_login_link(uuid)','admin_login_status(text)'] loop
    assert not has_function_privilege('anon','public.'||f,'execute') and has_function_privilege('authenticated','public.'||f,'execute'), f;
  end loop;
  assert not has_function_privilege('anon','public.open_login_link(text)','execute');
  assert not has_function_privilege('authenticated','public.open_login_link(text)','execute');
  assert has_function_privilege('service_role','public.open_login_link(text)','execute');
  assert not has_table_privilege('authenticated','private.login_links','select') and not has_table_privilege('service_role','private.login_links','select');
  foreach f in array array['require_login_admin()',format('admin_begin_login(''driver'',%L,null,true,false)',d),format('admin_cancel_login_link(%L)',login)] loop
    perform set_config('test.aal','aal1',true);
    perform pg_temp.fails('select public.'||f,'MFA_REQUIRED');
    perform set_config('test.aal','aal2',true);
    perform set_config('test.actor',stranger::text,true);
    perform pg_temp.fails('select public.'||f,'NOT_AUTHORIZED');
    perform set_config('test.actor',admin::text,true);
  end loop;
  assert not exists(select from private.login_links);

  -- Only a login that belongs to that driver or restaurant, and never the admin's own.
  perform pg_temp.fails(format('select public.admin_begin_login(''driver'',%L,%L,true,false)',d,owner),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''driver'',%L,null,true,false)',place),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''restaurant'',%L,%L,true,false)',place,login),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''restaurant'',%L,%L,true,false)',place,admin),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''restaurant'',%L,null,true,false)',place),'NOT_ELIGIBLE');
  perform pg_temp.fails(format('select public.admin_begin_login(''other'',%L,%L,true,false)',d,login),'NOT_ELIGIBLE');
  assert (select count(*)=2 from auth.sessions);

  select coalesce(max(id),0) into log_before from private.admin_record_log;
  select * into r from public.admin_begin_login('driver',d,null,true,true);
  assert r.profile_id=login and r.login='01020000001@sharmeats.com' and r.secret ~ '^[0-9a-f]{40}$';
  a:=r.secret;
  assert not exists(select from auth.sessions where user_id=login) and exists(select from auth.sessions where user_id=owner);
  select * into r from public.admin_login_status('driver') s where s.record_id=d;
  assert r.link_state='sent' and r.signed_in_at is null and r.link_expires_at between now()+interval '2 days 23 hours' and now()+interval '3 days 1 hour';
  -- Neither the secret nor what partner-start sends is kept, and both alone open nothing.
  assert not exists(select from private.login_links l where l::text like '%'||a||'%' or l::text like '%'||pg_temp.proof(a)||'%');
  assert not exists(select from public.open_login_link(a)) and not pg_temp.opens(repeat('b',40));
  assert not exists(select from public.open_login_link((select token_hash from private.login_links where ended_at is null)));
  -- Opening shows a password that works, the same one each time, and changes nothing.
  select encrypted_password into seen from auth.users where id=login;
  select * into r from public.open_login_link(pg_temp.proof(a));
  assert r.kind='driver' and r.display_name='Fixture Driver' and r.login='01020000001@sharmeats.com';
  assert r.password ~ '^[b-z]{4}-[2-9]{4}-[b-z]{4}$' and pg_temp.works(login,r.password);
  assert (select password=r.password from public.open_login_link(pg_temp.proof(a)));
  n:=2;
  while pg_temp.opens(a) loop n:=n+1; end loop;
  assert n=20, 'twenty openings in all, not '||n;
  assert (select encrypted_password=seen from auth.users where id=login);
  assert (select link_state='expired' from public.admin_login_status('driver') s where s.record_id=d);

  -- A newer link ends the older one and its password. So does showing it on the spot.
  a:=pg_temp.make('driver',d,login,true);
  select password into seen from public.open_login_link(pg_temp.proof(a));
  b:=pg_temp.make('driver',d,login,true);
  assert not pg_temp.opens(a) and not pg_temp.works(login,seen) and pg_temp.opens(b);
  assert (select link_state='opened' from public.admin_login_status('driver') s where s.record_id=d);
  a:=pg_temp.make('driver',d,login,false);
  assert not pg_temp.opens(b) and pg_temp.works(login,a);
  -- An old sign-in doesn't end a new link. A new one does.
  update auth.users set last_sign_in_at=now()-interval '1 day' where id=login;
  a:=pg_temp.make('driver',d,login,true);
  select password into seen from public.open_login_link(pg_temp.proof(a));
  update auth.users set last_sign_in_at=clock_timestamp() where id=login;
  assert not pg_temp.opens(a);
  assert (select link_state='used' from public.admin_login_status('driver') s where s.record_id=d);
  -- Cancelling then leaves the password of someone who signed in alone.
  assert public.admin_cancel_login_link(login) and not public.admin_cancel_login_link(login);
  assert pg_temp.works(login,seen);
  update auth.users set last_sign_in_at=null where id=login;
  -- Before that, cancelling ends the password too, and the salt is gone.
  a:=pg_temp.make('driver',d,login,true);
  select password into seen from public.open_login_link(pg_temp.proof(a));
  assert public.admin_cancel_login_link(login) and not pg_temp.opens(a) and not pg_temp.works(login,seen);
  assert not exists(select from private.login_links where ended_at is not null and salt is not null);
  -- A password changed by any other road: the link shows none that doesn't work.
  a:=pg_temp.make('driver',d,login,true);
  select encrypted_password into seen from auth.users where id=login;
  update auth.users set encrypted_password=extensions.crypt('something-else',extensions.gen_salt('bf',4)) where id=login;
  assert not pg_temp.opens(a);
  update auth.users set encrypted_password=seen where id=login;
  assert pg_temp.opens(a);
  -- Expired, switched off, blocked, deleted.
  update private.login_links set expires_at=now() where ended_at is null;
  assert not pg_temp.opens(a);
  update private.login_links set expires_at=now()+interval '1 day' where ended_at is null;
  update public.drivers set is_active=false where id=d;
  assert not pg_temp.opens(a);
  update public.drivers set is_active=true where id=d;
  update public.users set is_blocked=true where id=login;
  assert not pg_temp.opens(a);
  update public.users set is_blocked=false where id=login;
  assert pg_temp.opens(a);
  delete from public.drivers where id=d;
  assert not pg_temp.opens(a);

  -- A restaurant's link names the restaurant and ends with the person's access.
  a:=pg_temp.make('restaurant',place,owner,true);
  select * into r from public.open_login_link(pg_temp.proof(a));
  assert r.kind='restaurant' and r.login='owner@example.invalid' and r.display_name=(select name from public.restaurants where id=place);
  delete from public.merchant_staff where profile_id=owner;
  assert not pg_temp.opens(a);

  -- Easy to read, and different every time.
  assert (select count(distinct x)=500 and bool_and(x ~ '^[bcdfghjkmnpqrstvwxyz]{4}-[2-9]{4}-[bcdfghjkmnpqrstvwxyz]{4}$')
    from (select private.readable_password(extensions.gen_random_bytes(20)) as x from generate_series(1,500)) y);

  -- The log says what happened to whom, without a secret or a personal detail.
  assert (select array_agg(distinct action order by action)=array['login_cancelled','login_link','login_made','login_shown'] from private.admin_record_log where id>log_before);
  assert exists(select from private.admin_record_log where id>log_before and kind='restaurant_login' and record_id=owner);
  assert not exists(select from private.admin_record_log l where l.id>log_before and (l::text ~ '(Fixture|@|1020000001)' or strpos(l::text,a)>0 or strpos(l::text,b)>0));
end $$;
\echo Private login links: who, once, how long and what ends them passed.
rollback;
