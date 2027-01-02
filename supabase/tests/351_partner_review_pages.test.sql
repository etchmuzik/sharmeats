\set ON_ERROR_STOP on
\ir partner_pages_fixture.sql
create function public.admin_onboarding_queue(text)
returns table(id uuid,name text,zone text,phone text,created_at timestamptz,onboarding_status text,onboarding_rejection_reason text,commission_pct numeric)
language sql stable as $$select r.id,r.name,r.zone,r.phone,r.created_at,r.onboarding_status,r.onboarding_rejection_reason,r.commission_pct
  from public.restaurants r where r.onboarding_status=$1$$;
create function public.admin_login_status(text) returns table(record_id uuid,signed_in_at timestamptz,link_state text)
language sql stable as $$select id,now(),null::text from public.restaurants$$;
create function public.admin_founding_recorded() returns setof uuid language sql stable as $$select id from public.restaurants where name='First'$$;
create function public.admin_menu_files(uuid) returns table(restaurant_id uuid,used_at timestamptz)
language sql stable as $$select m.restaurant_id,m.used_at from private.menu_files m$$;
create function public.partner_onboarding_checklist(uuid) returns jsonb language sql stable as $$select jsonb_build_object('restaurant',$1)$$;
create function public.admin_partner_applicant(uuid) returns jsonb language plpgsql stable as $$
begin
  if exists(select from public.restaurants where id=$1 and name='Failed') then raise exception 'lookup failed'; end if;
  return jsonb_build_object('who',$1);
end $$;
create function private.partner_login(uuid,text[]) returns boolean language sql stable as $$select true$$;
create function private.driver_papers_ok(uuid) returns boolean language sql stable as $$select false$$;
\ir ../migrations/351_partner_review_pages.sql

insert into public.restaurants(name,created_at,is_active,onboarding_status) values
  ('First',now()-interval '6 months',true,'submitted'),('Failed',now()-interval '4 months',false,'submitted'),
  ('Claim',now()-interval '3 months',true,'live'),('Done',now(),true,'approved'),('Gone',now(),false,'submitted');
insert into public.restaurants(name) select 'Other' from generate_series(1,48);
insert into private.removed_partners select 'restaurant',id from public.restaurants where name='Gone';
insert into private.shown_closed select id from public.restaurants where name in ('Claim','First');
insert into public.restaurant_claims(restaurant_id,contact_name) select id,'Applicant' from public.restaurants where name='Claim';
insert into private.menu_files(restaurant_id) select id from public.restaurants where name='First';
insert into public.kyc_documents(subject_type,subject_id,doc_type,status,created_at)
  select 'restaurant',id,'tax_card','approved',created_at from public.restaurants where name in ('First','Claim','Gone');
-- A thousand more recent uploads for a finished restaurant. Its latest version wins.
insert into public.kyc_documents(subject_type,subject_id,doc_type,status,created_at)
  select 'restaurant',id,'tax_card','pending',now()-n*interval '1 second' from public.restaurants cross join generate_series(1,1001) n where name='Done';
insert into public.kyc_documents(subject_type,subject_id,doc_type,status)
  select 'restaurant',id,'tax_card','approved' from public.restaurants where name='Done';
insert into public.drivers(name) values ('Driver');
insert into public.kyc_documents(subject_type,subject_id,doc_type) select 'driver',id,'national_id' from public.drivers;

do $$ declare result jsonb; first_id uuid;
begin
  assert not has_function_privilege('anon','public.admin_onboarding_page(text,integer,uuid)','execute');
  assert not has_function_privilege('anon','public.admin_kyc_page(boolean,integer,text,uuid)','execute');
  assert not has_function_privilege('authenticated','private.partner_review_summary(uuid)','execute');
  select id into first_id from public.restaurants where name='First';
  set local role authenticated;
  perform pg_temp.denied('select public.admin_onboarding_page(''submitted'',0,null)');
  perform pg_temp.denied('select public.admin_kyc_page(true,0,null,null)');
  perform set_config('test.actor','verified_admin',true);
  result:=public.admin_onboarding_page('submitted',0,null);
  assert result->>'total'='50' and jsonb_array_length(result->'items')=25;
  assert result#>>'{items,0,review,applicant,who}'=first_id::text and result#>>'{items,0,review,checklist,restaurant}'=first_id::text;
  assert result#>>'{items,0,docs,tax_card}'='approved' and result#>>'{items,0,founding}'='true';
  assert result#>>'{items,0,unused_files}'='1' and result#>>'{items,0,menu_files}'='1';
  assert result#>'{items,1,review}'='null'::jsonb and result#>>'{items,2,review,id}'=result#>>'{items,2,id}';
  assert jsonb_array_length(public.admin_onboarding_page('submitted',1,null)->'items')=25;
  assert public.admin_onboarding_page('submitted',0,first_id)->>'total'='1';
  assert public.admin_onboarding_page('rejected',0,first_id)->>'total'='0';

  result:=public.admin_kyc_page(true,0,null,null);
  assert result->>'waiting'='3' and result->>'total'='3';
  assert result#>>'{items,0,id}'=first_id::text and result#>>'{items,0,venue,shown}'='true';
  assert result#>>'{items,1,venue,claim,contact_name}'='Applicant' and result#>>'{items,2,rider,name}'='Driver';
  result:=public.admin_kyc_page(false,0,null,null);
  assert result->>'total'='4' and result#>>'{items,3,venue,name}'='Done';
  assert jsonb_array_length(result#>'{items,3,documents}')=1 and result#>>'{items,3,documents,0,status}'='approved';
  assert public.admin_kyc_page(false,0,'restaurant',first_id)->>'total'='1';
  assert public.admin_kyc_page(false,0,'driver',first_id)->>'total'='0';
  reset role;
  update public.restaurants set onboarding_status='approved' where id=first_id;
  delete from private.shown_closed where restaurant_id=first_id;
  assert public.admin_kyc_page(true,0,null,null)->>'waiting'='2';
end $$;
\ir ../../scripts/rollback-351-partner-review-pages.sql
rollback;
\echo 'PASS 351 partner review pages'
