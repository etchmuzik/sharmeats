\set ON_ERROR_STOP on
\set keep_mfa_authority_fixture on
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
begin;
create table public.orders(id uuid primary key);
create table public.order_assignments(id uuid primary key,order_id uuid,driver_id uuid,status text);
\ir ../migrations/251_dispatch_offer_receipts.sql
\ir ../migrations/255_dispatch_receipt_admin_assurance.sql
insert into orders values('00000000-0000-4000-8000-000000000701');
insert into order_assignments values('00000000-0000-4000-8000-000000000702','00000000-0000-4000-8000-000000000701',gen_random_uuid(),'rejected');
insert into private.dispatch_offer_receipts(actor_id,request_id,order_id,driver_id,assignment_id)
 select 'a0000000-0000-0000-0000-000000000001','00000000-0000-4000-8000-000000000703',order_id,driver_id,id from order_assignments;
insert into auth.mfa_factors(id,user_id,status) values(gen_random_uuid(),'a0000000-0000-0000-0000-000000000001','verified');
select set_config('request.jwt.claims','{"sub":"a0000000-0000-0000-0000-000000000001","aal":"aal2"}',true);
set local role authenticated;
do $$begin assert (select status='rejected' from get_dispatch_offer_receipt('00000000-0000-4000-8000-000000000703'));end $$;
reset role;
select set_config('request.jwt.claims','{"sub":"a0000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
set local role authenticated;
do $$begin assert not exists(select from get_dispatch_offer_receipt('00000000-0000-4000-8000-000000000703'));end $$;
reset role;
delete from auth.mfa_factors where user_id='a0000000-0000-0000-0000-000000000001';
select set_config('request.jwt.claims','{"sub":"a0000000-0000-0000-0000-000000000001","aal":"aal2"}',true);
set local role authenticated;
do $$begin assert not exists(select from get_dispatch_offer_receipt('00000000-0000-4000-8000-000000000703'));end $$;
reset role;
rollback;
