\set ON_ERROR_STOP on
\set keep_mfa_authority_fixture on
\ir 20260815044226_enforce_admin_mfa_authority.test.sql
begin;
create table public.restaurants(id uuid primary key,name text,is_active boolean default true);
create table public.orders(id uuid primary key,restaurant_id uuid,status text,placed_at timestamptz,accepted_at timestamptz,delivered_at timestamptz,
 scheduled_for timestamptz,eta_at timestamptz,rating_food integer);
create table public.order_status_events(order_id uuid,status text,created_at timestamptz,actor_role public.app_role,actor_id uuid);
\ir ../migrations/077_restaurant_scorecards.sql
\ir ../migrations/254_evidenced_restaurant_scorecards.sql
\ir ../migrations/256_fleet_scorecard_order.sql
insert into public.restaurants values('40000000-0000-0000-0000-000000000001','Cooking fixture',true),
 ('40000000-0000-0000-0000-000000000002','Other kitchen',true);
create temporary table cohort(kind text primary key,id uuid default gen_random_uuid());
insert into cohort(kind) values('immediate'),('scheduled'),('auto_only'),('before_accept'),('after_accept'),('rejected'),('accepted_then_rejected'),
 ('unknown_delivery'),('event_delivery'),('missing_promise'),('waiting');
insert into orders(id,restaurant_id,status,placed_at,accepted_at,delivered_at,scheduled_for,eta_at,rating_food)
 select id,'40000000-0000-0000-0000-000000000001',
 case when kind in('immediate','scheduled','unknown_delivery','event_delivery','missing_promise') then 'delivered'
      when kind in('before_accept','after_accept') then 'cancelled' when kind in('accepted_then_rejected','rejected') then 'rejected'
      when kind='auto_only' then 'ready' else 'placed' end,
 now()-interval '1 day',case when kind='after_accept' then now()-interval '15 hours' end,
 case when kind in('immediate','missing_promise') then now()-interval '10 hours' when kind='scheduled' then now()-interval '3 hours' end,
 case when kind='scheduled' then now()-interval '2 hours' end,
 case when kind='immediate' then now()-interval '11 hours' when kind in('scheduled','event_delivery') then now()-interval '12 hours' end,
 case when kind='immediate' then 5 when kind='scheduled' then 3 end from cohort;
insert into order_status_events(order_id,status,created_at,actor_role,actor_id)
 select c.id,e.step,now()-e.ago,case when e.actor is null then null else e.actor::app_role end,
  case when e.actor is null then null else 'e0000000-0000-0000-0000-000000000001'::uuid end
 from(values
 ('immediate','preparing',interval '12 hours','merchant_staff'),('immediate','ready',interval '11 hours 50 minutes','merchant_staff'),
 ('scheduled','accepted',interval '22 hours',null),('scheduled','preparing',interval '3 hours 45 minutes','merchant_staff'),
 ('scheduled','ready',interval '3 hours 15 minutes','merchant_staff'),('auto_only','accepted',interval '20 hours',null),
 ('auto_only','preparing',interval '19 hours',null),('auto_only','ready',interval '18 hours',null),
 ('accepted_then_rejected','accepted',interval '12 hours','merchant_staff'),('event_delivery','delivered',interval '12 hours','driver'),
 ('missing_promise','preparing',interval '12 hours','merchant_staff'),('missing_promise','ready',interval '13 hours','merchant_staff')
 ) e(kind,step,ago,actor) join cohort c on c.kind=e.kind;
select set_config('request.jwt.claims','{"sub":"e0000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
set local role authenticated;
do $merchant$
declare r record;
begin
 select * into strict r from restaurant_scorecard('40000000-0000-0000-0000-000000000001',30);
 assert r.orders=11 and r.accepted=8 and r.rejected=2 and r.cancelled=2 and r.delivered=5,to_jsonb(r)::text;
 assert r.acceptance_rate=.889 and r.reject_rate=.182 and r.cancel_rate=.182,to_jsonb(r)::text;
 assert r.avg_prep_minutes=20 and r.on_time_rate=.667 and r.avg_food_rating=4,to_jsonb(r)::text;
 begin perform restaurant_scorecard('40000000-0000-0000-0000-000000000002',30);raise exception 'Foreign restaurant metrics';exception when check_violation then assert sqlerrm='NOT_AUTHORIZED';end;
 begin perform all_restaurant_scorecards(30);raise exception 'Merchant fleet metrics';exception when check_violation then assert sqlerrm='NOT_AUTHORIZED';end;
end $merchant$;
reset role;
-- The mixed-surface RPC and the fleet wrapper retain actual live-factor MFA.
select set_config('request.jwt.claims','{"sub":"a0000000-0000-0000-0000-000000000001","aal":"aal1"}',true);
set local role authenticated;
do $$begin
 begin perform restaurant_scorecard('40000000-0000-0000-0000-000000000001',30);raise exception 'First-factor admin read';exception when check_violation then assert sqlerrm='NOT_AUTHORIZED';end;
 begin perform all_restaurant_scorecards(30);raise exception 'First-factor fleet read';exception when check_violation then assert sqlerrm='NOT_AUTHORIZED';end;
end $$;
reset role;
insert into auth.mfa_factors(id,user_id,status) values(gen_random_uuid(),'a0000000-0000-0000-0000-000000000001','verified');
select set_config('request.jwt.claims','{"sub":"a0000000-0000-0000-0000-000000000001","aal":"aal2"}',true);
set local role authenticated;
do $$declare blank record;begin
 assert (select avg_prep_minutes=20 and on_time_rate=.667 from all_restaurant_scorecards(30));
 select * into strict blank from restaurant_scorecard('40000000-0000-0000-0000-000000000002',30);
 assert blank.orders=0 and blank.acceptance_rate is null and blank.avg_prep_minutes is null and blank.on_time_rate is null;
end $$;
reset role;
-- An unrated kitchen can have observed failures. Missing observations never
-- create a flag. Identical metrics and identical display names still sort stably.
insert into public.restaurants (id,name) values
 ('40000000-0000-0000-0000-000000000003','Low rating'),
 ('40000000-0000-0000-0000-000000000004','No observations'),
 ('40000000-0000-0000-0000-000000000005','Same name'),
 ('40000000-0000-0000-0000-000000000006','Same name'),
 ('40000000-0000-0000-0000-000000000007','Unrated with rejection');
insert into public.orders (id,restaurant_id,placed_at,status,rating_food)
 select gen_random_uuid(),r.id,now()-interval '1 day',
        case when right(r.id::text,1)='7' then 'rejected' else 'placed' end,
        case right(r.id::text,1) when '3' then 3 when '5' then 5 when '6' then 5 end
 from public.restaurants r where right(r.id::text,1) in ('3','4','5','6','7');
set local role authenticated;
do $ranking$
declare ids text[];
begin
 select array_agg(right(restaurant_id::text,1) order by ordinal) into ids
 from all_restaurant_scorecards(30) with ordinality as fleet(
   restaurant_id,restaurant_name,orders,acceptance_rate,reject_rate,cancel_rate,on_time_rate,avg_prep_minutes,avg_food_rating,ordinal);
 assert ids = array['1','7','3','5','6','4'],ids::text;
end $ranking$;
reset role;
rollback;
