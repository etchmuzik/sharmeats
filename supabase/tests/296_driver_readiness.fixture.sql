-- Included by 295 inside its rollback-only transaction, with real shared guards.
create type public.vehicle_type as enum ('scooter','motorbike','bicycle','car');
alter table public.drivers alter column id set default gen_random_uuid(),
  add column name text,add column phone text,add column vehicle public.vehicle_type,
  add column plate text,add column status text,add column is_active boolean,
  add column current_geo text,add column last_ping_at timestamptz,add column updated_at timestamptz;
create table public.platform_settings(key text primary key,value jsonb);
create table public.orders(id uuid primary key, status text);
create table public.order_assignments(id uuid default gen_random_uuid(),driver_id uuid,order_id uuid,status text,offer_expires_at timestamptz);
create function private.driver_has_live_job(p_driver_id uuid) returns boolean language sql stable as $$
  select exists(select from public.order_assignments a join public.orders o on o.id=a.order_id
    where a.driver_id=p_driver_id and a.status='accepted' and o.status in ('placed','accepted','preparing','ready','picked_up','out_for_delivery'))
$$;
-- Stand in for the PostGIS distance calculation on plain PostgreSQL.
create domain geography as text;
create function public.nearest_drivers(geography,integer,integer) returns setof uuid language sql stable as $$
  select d.id from public.drivers d
  where d.is_active and d.is_verified and d.status='online' and d.current_geo is not null
  limit $3
$$;
\ir ../migrations/296_driver_readiness.sql

set local plpgsql.check_asserts=on;
do $$
declare
  admin uuid:=gen_random_uuid(); account uuid; other uuid; rider uuid; doc text; file text; evidence uuid;
  first_order uuid; next_order uuid; assignment uuid; mobile text;
begin
  insert into auth.users(id,email) values(admin,'rider-ops@example.invalid');
  insert into public.users(id,role) values(admin,'admin');
  assert not has_function_privilege('anon','public.admin_rider_readiness()','execute');
  assert not has_function_privilege('authenticated','private.guard_driver_offer()','execute');
  for i in 1..10 loop
    account:=gen_random_uuid(); other:=gen_random_uuid();
    first_order:=gen_random_uuid(); next_order:=gen_random_uuid();
    mobile:='010'||lpad(i::text,8,'0');
    insert into auth.users(id,email) values(account,account||'@example.invalid'),(other,other||'@example.invalid');
    insert into public.users(id) values(account),(other);
    perform set_config('test.actor',account::text,true);
    begin
      perform public.provision_driver(account,'Rider',mobile);
      raise exception 'Self-provisioned';
    exception when check_violation then assert sqlerrm='NOT_AUTHORIZED'; end;
    perform set_config('test.actor',admin::text,true);
    update auth.users set email_confirmed_at=null where id=other;
    begin
      perform public.provision_driver(other,'Pending',mobile);
      raise exception 'Unconfirmed account accepted';
    exception when check_violation then assert sqlerrm='NOT_ELIGIBLE'; end;
    update auth.users set email_confirmed_at=now() where id=other;
    rider:=public.provision_driver(account,'Fixture rider',mobile);
    assert public.provision_driver(account,'Fixture rider','002'||mobile)=rider;
    assert (select phone='+2'||mobile and status='offline' and not is_verified from public.drivers where id=rider);
    begin
      perform public.provision_driver(other,'Duplicate','+2'||mobile);
      raise exception 'Duplicate number accepted';
    exception when check_violation then assert sqlerrm='RIDER_PHONE_EXISTS'; end;
    assert (select role='customer' from public.users where id=other);
    begin
      update public.drivers set status='online' where id=rider;
      raise exception 'Unverified driver went online';
    exception when check_violation then assert sqlerrm='DRIVER_NOT_ELIGIBLE'; end;
    foreach doc in array array['national_id','driving_license','vehicle_reg'] loop
      file:=account||'/driver-'||doc||'-1.jpg';
      insert into storage.objects values('kyc',file);
      insert into public.kyc_documents(subject_id,subject_type,doc_type,storage_path)
        values(rider,'driver',doc,file) returning id into evidence;
      begin
        perform public.admin_set_driver_state(rider,true,true);
        raise exception 'Approved before three documents';
      exception when check_violation then assert sqlerrm='KYC_INCOMPLETE'; end;
      perform public.review_kyc_document(evidence,true);
    end loop;
    assert (select login_ok and documents_ok and documents->>'vehicle_reg'='approved'
      from public.admin_rider_readiness() where driver_id=rider);
    perform public.admin_set_driver_state(rider,true,true);
    assert (select status='offline' from public.drivers where id=rider);
    perform set_config('test.actor',account::text,true);
    assert (select state='verified' from public.my_driver_state());
    update public.drivers set status='online',current_geo='fix',last_ping_at=now()-interval '4 hours' where id=rider;
    insert into public.orders values(first_order,'ready'),(next_order,'preparing');
    begin
      insert into public.order_assignments(driver_id,order_id,status,offer_expires_at) values(rider,first_order,'offered',now()+interval '1 hour');
      raise exception 'Stale GPS accepted';
    exception when check_violation then assert sqlerrm='DRIVER_NOT_ELIGIBLE'; end;
    update public.drivers set last_ping_at=now() where id=rider;
    insert into public.order_assignments(driver_id,order_id,status,offer_expires_at)
      values(rider,first_order,'offered',now()+interval '1 hour') returning id into assignment;
    assert not exists(select from public.nearest_drivers(null,100,10) d where d=rider);
    begin
      insert into public.order_assignments(driver_id,order_id,status,offer_expires_at)
        values(rider,next_order,'offered',now()+interval '1 hour');
      raise exception 'Concurrent offer allowed';
    exception when check_violation then assert sqlerrm='DRIVER_NOT_ELIGIBLE'; end;
    update public.users set is_blocked=true where id=account;
    assert (select state='suspended' from public.my_driver_state());
    begin
      update public.order_assignments set status='accepted' where id=assignment;
      raise exception 'Blocked account accepted offer';
    exception when check_violation then assert sqlerrm='DRIVER_NOT_ELIGIBLE'; end;
    update public.users set is_blocked=false where id=account;
    update public.order_assignments set status='accepted' where id=assignment;
    update public.drivers set status='on_job' where id=rider;
    begin
      update public.order_assignments set status='reassigned' where id=assignment;
      raise exception 'Reassigned after acceptance';
    exception when check_violation then assert sqlerrm='OFFER_CHANGED'; end;
    update public.orders set status='delivered' where id=first_order;
    update public.drivers set status='online' where id=rider;
    assert exists(select from public.nearest_drivers(null,100,10) d where d=rider);
    insert into public.kyc_documents(subject_id,subject_type,doc_type,storage_path)
      values(rider,'driver','national_id',account||'/driver-national_id-2.jpg');
    assert (select state='pending' from public.my_driver_state());
    assert (select status='offline' and not is_verified from public.drivers where id=rider);
    perform set_config('test.actor',admin::text,true);
    begin
      perform public.admin_set_driver_state(rider,true,true);
      raise exception 'Superseded evidence accepted';
    exception when check_violation then assert sqlerrm='KYC_INCOMPLETE'; end;
  end loop;
end $$;
\echo Ten rider readiness, offer and reassignment checks passed.
