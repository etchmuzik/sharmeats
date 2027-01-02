\set ON_ERROR_STOP on
\ir partner_pages_fixture.sql
create table private.partner_inquiries(id uuid primary key default gen_random_uuid(),kind text,contact_name text,phone text,
  area text,status text,created_at timestamptz default now(),receipt_digest text);
create table public.merchant_staff(profile_id uuid,restaurant_id uuid);
create table public.driver_applications(phone text,status text);
create table private.kitchen_providers(status text);
create table private.partner_joins(id uuid,kind text,details jsonb,phone text,created_at timestamptz,finished_at timestamptz);
create table private.sample_shops(restaurant_id uuid);
create table private.self_opening(restaurant_id uuid,held text[],ready_since timestamptz,opened_at timestamptz,stopped_at timestamptz,stopped_why text);
create function private.partner_switch(text) returns boolean language sql stable as $$select false$$;
create function private.opening_missing(public.restaurants) returns text[] language sql stable as
  $$select case when $1.name='Complete' then '{}' else '{dishes}' end::text[]$$;
create function private.papers_seen_at(text,uuid) returns timestamptz language sql stable as $$select null::timestamptz$$;
create function private.driver_can_work(uuid) returns boolean language sql stable as $$select false$$;
create function private.driver_paper_refused(uuid) returns boolean language sql stable as $$select false$$;
create function private.partner_mobile(text) returns text language sql stable as $$select $1$$;
create function public.claim_review_status(uuid) returns jsonb language sql stable as $$select '{"verified":true}'::jsonb$$;
\ir ../migrations/350_partner_queue_pages.sql

insert into private.partner_inquiries(phone,status) select '123','contacted' from generate_series(1,200);
insert into private.partner_inquiries(phone,status,created_at) values ('123','new',now()-interval '2 months'),('456','closed',now());
insert into public.restaurants(name,created_at) values ('Complete',now()-interval '1 month');
insert into public.restaurants(name) select 'Incomplete' from generate_series(1,201);
insert into private.shown_closed select id from public.restaurants where name='Complete';
update public.restaurants set is_active=true where name='Complete';
insert into public.restaurant_claims(restaurant_id,contact_name,created_at)
  select id,name,created_at from public.restaurants;
insert into public.drivers(name,created_at) values('First rider',now()-interval '3 months');
insert into public.drivers(name,is_active) select 'Paused',false from generate_series(1,201);
insert into public.kyc_documents(subject_type,subject_id,doc_type,status,created_at)
  select 'driver',id,'national_id','pending',now()-interval '1 day' from public.drivers where name='First rider';
insert into public.kyc_documents(subject_type,subject_id,doc_type,status)
  select 'driver',id,'national_id','approved' from public.drivers where name='First rider';

do $$ declare result jsonb; shop uuid;
begin
  assert not has_function_privilege('anon','public.admin_partner_inquiries_page(boolean,integer)','execute');
  assert not has_function_privilege('anon','public.admin_partner_board_page(integer,text,uuid)','execute');
  assert not has_function_privilege('anon','public.admin_claims_page(text,integer,uuid)','execute');
  select id into shop from public.restaurants where name='Complete';
  set local role authenticated;
  perform pg_temp.denied('select public.admin_partner_inquiries_page(false,0)');
  perform pg_temp.denied('select public.admin_partner_board_page(0,null,null)');
  perform pg_temp.denied('select public.admin_claims_page(''pending'',0,null)');
  perform set_config('test.actor','verified_admin',true);

  result:=public.admin_partner_inquiries_page(false,0);
  assert result->>'total'='201' and result->>'waiting'='1' and jsonb_array_length(result->'items')=25;
  assert result#>>'{items,0,status}'='new' and result#>>'{items,0,same_number}'='200';
  assert not (result#>'{items,0}' ? 'receipt_digest');
  result:=public.admin_partner_inquiries_page(true,8);
  assert jsonb_array_length(result->'items')=2 and result#>>'{items,1,status}'='closed' and result->>'waiting'='1';

  result:=public.admin_partner_board_page(0,null,null);
  assert result->>'total'='404' and result#>>'{counts,you}'='2' and result#>>'{counts,off}'='201';
  assert result#>>'{items,0,record,name}'='First rider' and result#>>'{items,0,record,papers_waiting}'='false';
  assert result#>>'{items,1,record,name}'='Complete' and result#>>'{items,1,record,shown_closed}'='true';
  assert jsonb_array_length(public.admin_partner_board_page(16,null,null)->'items')=4;
  assert public.admin_partner_board_page(0,'restaurant',shop)->>'total'='1';
  assert public.admin_partner_board_page(0,'driver',shop)->>'total'='0';
  result:=public.admin_claims_page('pending',0,null);
  assert result->>'total'='202' and result#>>'{items,0,restaurant_name}'='Complete';
  result:=public.admin_claims_page('pending',0,shop);
  assert result->>'total'='1' and result#>>'{items,0,shown}'='true' and result#>>'{items,0,review,verified}'='true';
  reset role;
end $$;
\ir ../../scripts/rollback-350-partner-queue-pages.sql
rollback;
\echo 'PASS 350 partner queue pages'
