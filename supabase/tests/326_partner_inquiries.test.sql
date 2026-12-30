-- Made-up people in an empty database. Everything is rolled back.
\set ON_ERROR_STOP on
\set keep_rider_fixture 1
\ir 310_rider_application_portal.test.sql
-- 322's own test covers this check; here it only has to be the one that is asked.
create function private.require_admin_with_code() returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(current_setting('test.boss',true),'')<>'yes' then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
end $$;
create table public.test_alerts(kind text, body text);
create function private.team_alert(p_kind text, p_text text) returns void language sql security definer set search_path = '' as
  $$insert into public.test_alerts values(p_kind,p_text)$$;
\ir ../migrations/326_partner_inquiries.sql

-- 310's fixture leaves its transaction open.
savepoint made_up;
set local plpgsql.check_asserts = on;
create function pg_temp.fails(p_sql text, p_error text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if starts_with(sqlerrm,p_error) then return; end if;
    raise exception '% gave %, not %', p_sql, sqlerrm, p_error;
  end;
  raise exception '% was allowed', p_sql;
end $$;
create function pg_temp.key(p_n int) returns text language sql as $$select encode(sha256(convert_to('made up '||p_n,'UTF8')),'hex')$$;
create function pg_temp.ask(p_n int, p_kind text default 'grocery', p_phone text default '01000000001', p_name text default 'Test Person',
  p_business text default 'Test Shop', p_area text default 'other', p_consent boolean default true) returns text language sql as $$
  select format('select public.submit_partner_inquiry(%L,%L,%L,%L,%L,%L,%L)',pg_temp.key(p_n),p_kind,p_name,p_business,p_phone,p_area,p_consent)
$$;
grant execute on all functions in schema pg_temp to anon, authenticated;

do $$ declare answer jsonb; saved jsonb:='{"kind":"grocery","status":"new"}'; list jsonb; item uuid; k text; begin
  assert not has_table_privilege('anon','private.partner_inquiries','select') and not has_table_privilege('authenticated','private.partner_inquiries','select');
  assert not has_function_privilege('anon','public.admin_partner_inquiries(boolean)','execute')
    and not has_function_privilege('anon','public.admin_set_partner_inquiry(uuid,text)','execute');
  set local role anon;
  execute pg_temp.ask(1) into answer; assert answer=saved;
  -- The answer was lost. The same request again, however it is typed, is the same one.
  execute pg_temp.ask(1,p_phone=>'+20 100 000 0001',p_name=>' Test Person ') into answer; assert answer=saved;
  -- Anything else on that receipt is refused, never acknowledged.
  perform pg_temp.fails(pg_temp.ask(1,'meal_plan'),'INQUIRY_MISMATCH');
  perform pg_temp.fails(pg_temp.ask(1,p_phone=>'01000000002'),'INQUIRY_MISMATCH');
  perform pg_temp.fails(pg_temp.ask(1,p_phone=>'x'),'INQUIRY_MISMATCH');
  perform pg_temp.fails(pg_temp.ask(1,p_name=>'Somebody Else'),'INQUIRY_MISMATCH');
  perform pg_temp.fails(pg_temp.ask(1,p_business=>'Another Shop'),'INQUIRY_MISMATCH');
  perform pg_temp.fails(pg_temp.ask(1,p_area=>null),'INQUIRY_MISMATCH');
  assert public.get_partner_inquiry_status(pg_temp.key(1))=saved;
  -- With its own receipt the second request is saved as what it is.
  execute pg_temp.ask(7,'meal_plan','01000000007') into answer; assert answer='{"kind":"meal_plan","status":"new"}';
  assert public.get_partner_inquiry_status(pg_temp.key(99)) is null and public.get_partner_inquiry_status('x') is null and public.get_partner_inquiry_status(null) is null;
  foreach k in array array['restaurant','home_cook','private_chef','driver','admin',''] loop perform pg_temp.fails(pg_temp.ask(2,k),'INQUIRY_INVALID'); end loop;
  perform pg_temp.fails(pg_temp.ask(2,null),'INQUIRY_INVALID');
  perform pg_temp.fails(pg_temp.ask(2,p_phone=>'+971500000000'),'INQUIRY_INVALID');
  perform pg_temp.fails(pg_temp.ask(2,p_name=>' x '),'INQUIRY_INVALID');
  perform pg_temp.fails(pg_temp.ask(2,p_business=>E'Shop\nTwo'),'INQUIRY_INVALID');
  perform pg_temp.fails(pg_temp.ask(2,p_area=>'mars'),'INQUIRY_INVALID');
  perform pg_temp.fails(pg_temp.ask(2,p_consent=>false),'INQUIRY_INVALID');
  perform pg_temp.fails(pg_temp.ask(2,p_consent=>null),'INQUIRY_INVALID');
  perform pg_temp.fails('select public.submit_partner_inquiry(''short'',''grocery'',''Test Person'',''Test Shop'',''01000000001'',''other'',true)','INQUIRY_INVALID');
  -- Three a day from one number, however it is written.
  execute pg_temp.ask(3,'shop','+20 100 000 0001'); execute pg_temp.ask(4,'pharmacy','٠١٠٠٠٠٠٠٠٠١');
  perform pg_temp.fails(pg_temp.ask(5),'INQUIRY_UNAVAILABLE');
  reset role;
  assert (select count(*)=4 and bool_and(body not like '%Test%' and body not like '%0100%') from public.test_alerts);
  assert (select kind='grocery' and contact_name='Test Person' from private.partner_inquiries where receipt_digest=sha256(convert_to(pg_temp.key(1),'UTF8')));

  set local role authenticated;
  perform pg_temp.fails('select public.admin_partner_inquiries()','NOT_AUTHORIZED');
  perform pg_temp.fails(format('select public.admin_set_partner_inquiry(%L,%L)',gen_random_uuid(),'closed'),'NOT_AUTHORIZED');
  perform set_config('test.boss','yes',true);
  list:=public.admin_partner_inquiries();
  assert jsonb_array_length(list)=4 and list->0->>'same_number'='2' and not list->0 ? 'receipt_digest', list::text;
  item:=(list->0->>'id')::uuid;
  perform pg_temp.fails(format('select public.admin_set_partner_inquiry(%L,%L)',item,'approved'),'INQUIRY_INVALID');
  perform pg_temp.fails(format('select public.admin_set_partner_inquiry(%L,%L)',gen_random_uuid(),'closed'),'INQUIRY_NOT_FOUND');
  perform public.admin_set_partner_inquiry(item,'contacted');
  assert public.admin_partner_inquiries() @> jsonb_build_array(jsonb_build_object('id',item,'status','contacted'));
  perform public.admin_set_partner_inquiry(item,'closed');
  assert jsonb_array_length(public.admin_partner_inquiries())=3 and jsonb_array_length(public.admin_partner_inquiries(true))=4;
  reset role;
  -- Everyone together: 60 an hour.
  insert into private.partner_inquiries(receipt_digest,kind,contact_name,business_name,phone,area,consent_at)
    select sha256(convert_to('fill '||n,'UTF8')),'shop','Test Person','Test Shop','+2010000001'||lpad(n::text,2,'0'),'other',now() from generate_series(1,56) n;
  set local role anon;
  perform pg_temp.fails(pg_temp.ask(6,p_phone=>'01000000009'),'INQUIRY_UNAVAILABLE');
  reset role;
end $$;

-- The undo stops new requests. The saved ones, their private links and the admin list stay.
\ir ../../scripts/rollback-326-partner-inquiries.sql
do $$ declare item uuid; begin
  perform set_config('test.boss','yes',true);
  set local role anon;
  perform pg_temp.fails(pg_temp.ask(8,p_phone=>'01000000008'),'permission denied');
  assert public.get_partner_inquiry_status(pg_temp.key(1))->>'kind'='grocery';
  set local role authenticated;
  perform pg_temp.fails(pg_temp.ask(8,p_phone=>'01000000008'),'permission denied');
  assert jsonb_array_length(public.admin_partner_inquiries(true))=60;
  select (row->>'id')::uuid into item from jsonb_array_elements(public.admin_partner_inquiries()) row limit 1;
  perform public.admin_set_partner_inquiry(item,'contacted');
  reset role;
end $$;
rollback;
\echo 'PASS 326 partner inquiries'
