\set ON_ERROR_STOP on
-- Use the complete incident authority including pickup holds and item recovery.
\ir 240_order_handoff_interruptions.test.sql
begin;
alter table orders add column dropoff_preference text;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
create table storage.objects(bucket_id text,name text,primary key(bucket_id,name));
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
create or replace function public.auth_role() returns public.app_role language sql stable set search_path='' as $$select nullif(current_setting('test.role',true),'')::public.app_role$$;
create or replace function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
\ir ../migrations/194_proof_of_delivery.sql
\ir ../migrations/243_driver_proof_receipts.sql
\ir ../migrations/244_missing_delivery_photo_reviews.sql
create temporary table pd(label text primary key,id uuid default gen_random_uuid());
insert into pd(label) values('absent'),('alternate'),('orphan_receipt'),('recent'),('old'),('optional'),('self_delivery'),('verified');
insert into orders(id,user_id,restaurant_id,assigned_driver_id,dropoff_preference,status,delivered_at,payment_method,payment_status,total_egp,fulfillment_type)
 select pd.id,f.buyer,f.venue,f.vehicle,case label when 'optional' then 'meet_at_door' when 'alternate' then 'no_bell' else 'leave_at_door' end,
 'delivered',now()-case label when 'old' then interval '4 days' when 'recent' then interval '2 minutes' else interval '30 minutes' end,
 'cash_on_delivery','paid',210,case label when 'self_delivery' then 'self_delivery' else 'platform' end from f,pd;
do $test$
declare v f%rowtype; h hf%rowtype; absent uuid; alternate uuid; orphan uuid; verified uuid; path text; receipt uuid; eid int; due timestamptz; other uuid:=gen_random_uuid(); result jsonb;
begin
 select * into v from f;select * into h from hf;
 select id into absent from pd where label='absent';select id into alternate from pd where label='alternate';
 select id into orphan from pd where label='orphan_receipt';select id into verified from pd where label='verified';
 perform pg_temp.login(v.courier,'driver');
 path:=v.courier::text||'/'||verified::text||'-984.png';
 insert into storage.objects values('delivery-proof',path);
 perform confirm_uploaded_delivery_proof(verified,path);
 -- A metadata-only historical receipt and an upload without an indexed receipt are both incomplete.
 insert into delivery_proofs(order_id,driver_id,storage_path) values(orphan,v.vehicle,v.courier::text||'/'||orphan::text||'-111.jpg');
 path:=v.courier::text||'/'||absent::text||'-12345.jpg';insert into storage.objects values('delivery-proof',path);
 perform set_config('test.uid','',true); perform private.sync_order_ops_exceptions(); perform private.sync_order_ops_exceptions();
 assert (select count(*)=3 from private.delivery_photo_reviews where order_id in(select id from pd)), 'discovery affected optional, recent, historic or verified orders';
 select episode,response_due_at into strict eid,due from private.order_ops_exceptions where order_id=absent and owner_id=h.ops and resolved_at is null;
 assert (select count(*)=1 from private.order_ops_events where order_id=absent and event='opened');
 perform pg_temp.login(v.buyer,'customer');execute 'set local role authenticated';
 assert not exists(select from get_my_order_recovery(absent));
 assert not exists(select from delivery_proofs where order_id=verified), 'customer can read the photo';
 begin perform get_ops_delivery_photo_review(absent);raise exception 'customer read private review';exception when insufficient_privilege then null;end;
 begin perform review_delivery_photo_exception(absent,eid,'customer_confirmation','CASE-1001');raise exception 'customer bypassed photo review';exception when insufficient_privilege then null;end;
 execute 'reset role';
 -- The effective role is NULL before admin MFA. A raw admin profile is insufficient.
 perform set_config('test.uid',v.stranger::text,true);perform set_config('test.role','',true);
 begin perform get_ops_delivery_photo_review(absent);raise exception 'unverified admin could see private photo review';exception when insufficient_privilege then null;end;
 begin perform review_delivery_photo_exception(absent,eid,'customer_confirmation','CASE-1001');raise exception 'unverified admin could change photo review';exception when insufficient_privilege then null;end;
 assert get_order_handoff_issue(h.ticket) is null, 'unverified operator session can read another order handoff';
 insert into users(id,role) values(other,'dispatcher');perform pg_temp.login(other,'dispatcher');
 begin perform review_delivery_photo_exception(absent,eid,'customer_confirmation','CASE-1001');raise exception 'another dispatcher changed review';exception when insufficient_privilege then null;end;
 perform pg_temp.login(h.ops,'dispatcher');execute 'set local role authenticated';
 assert exists(select from delivery_proofs where order_id=verified), 'ops lost existing photo visibility';
 begin perform manage_order_ops_exception(absent,eid,'resolve');raise exception 'operator closed missing proof';exception when check_violation then assert sqlerrm='RECOVERY_NOT_CONFIRMED';end;
 begin perform review_delivery_photo_exception(absent,eid,'check_upload',null);raise exception 'object without receipt counted';exception when check_violation then assert sqlerrm='PHOTO_STILL_MISSING';end;
 execute 'reset role';
 update orders set delivered_at=now()-interval '8 days',dropoff_preference='meet_at_door' where id=absent;
 perform private.sync_order_ops_exceptions();
 assert (select resolved_at is null and response_due_at=due and owner_id=h.ops from private.order_ops_exceptions where order_id=absent), 'aged-out review lost owner/deadline';
 perform pg_temp.login(v.courier,'driver');
 receipt:=confirm_uploaded_delivery_proof(absent,path);assert receipt=confirm_uploaded_delivery_proof(absent,path);
 perform set_config('test.uid','',true);perform private.sync_order_ops_exceptions();perform private.sync_order_ops_exceptions();
 assert (select photo_id=receipt and resolved_at is not null and alternative_source is null from private.delivery_photo_reviews where order_id=absent);
 assert (select count(*)=1 from private.order_ops_events where order_id=absent and event='recovered');
 assert (select count(*)=1 from delivery_proofs where order_id=absent);
 assert (select resolved_at is null from private.delivery_photo_reviews where order_id=orphan), 'metadata without stored object recovered';
 perform pg_temp.login(h.ops,'dispatcher');
 assert exists(select from order_ops_exception_history(absent) where source='delivery_photo' and event='uploaded_photo_verified');
 select episode into eid from private.order_ops_exceptions where order_id=alternate;
 begin perform review_delivery_photo_exception(alternate,eid+1,'reception_confirmation','DESK-4401');raise exception 'stale episode changed review';exception when check_violation then assert sqlerrm='EXCEPTION_CHANGED';end;
 begin perform review_delivery_photo_exception(alternate,eid,'reception_confirmation','');raise exception 'alternative without evidence';exception when check_violation then assert sqlerrm='EVIDENCE_REFERENCE_REQUIRED';end;
 result:=review_delivery_photo_exception(alternate,eid,'reception_confirmation','DESK-4401');
 assert result->>'status'='alternative_recorded' and result->>'evidence_reference'='DESK-4401';
 assert result=review_delivery_photo_exception(alternate,eid,'reception_confirmation','DESK-4401');
 begin perform review_delivery_photo_exception(alternate,eid,'customer_confirmation','CASE-0010');raise exception 'late alternative rewrote the evidence';exception when check_violation then assert sqlerrm='EXCEPTION_CHANGED';end;
 assert exists(select from order_ops_exception_history(alternate) where source='delivery_photo' and event='reception_confirmation' and actor='Dispatch');
 assert exists(select from ops_deliveries_missing_proof(now()-interval '31 days') where order_id=alternate), 'manual alternative invented a photo';
 assert not exists(select from delivery_proofs where order_id=alternate);
 assert (select bool_and(o.status='delivered' and o.payment_status='paid' and o.total_egp=210) from orders o join pd on o.id=pd.id);
end;
$test$;

-- A transition is durable before its grace period ends, even if the sweeper is
-- unavailable for days. No incident or payment change occurs during the grace.
do $test$
declare late uuid:=gen_random_uuid(); v f%rowtype;
begin
 select * into v from f;
 update public.platform_settings set value=to_jsonb('invalid'::text) where key='delivery_photo_reconnect_minutes';
 assert private.delivery_photo_grace()=interval '15 minutes', 'malformed configuration blocked delivery';
 insert into orders(id,user_id,restaurant_id,assigned_driver_id,dropoff_preference,status,payment_method,payment_status)
 values(late,v.buyer,v.venue,v.vehicle,'no_bell','out_for_delivery','cash_on_delivery','paid');
 update orders set status='delivered',delivered_at=now() where id=late;
 assert exists(select from private.delivery_photo_reviews where order_id=late and required_since>now());
 perform private.sync_order_ops_exceptions();
 assert not exists(select from private.order_ops_exceptions where order_id=late);
 update orders set delivered_at=now()-interval '5 days' where id=late;
 update private.delivery_photo_reviews set required_since=now()-interval '5 days' where order_id=late;
 perform private.sync_order_ops_exceptions();
 assert exists(select from private.order_ops_exceptions where order_id=late and resolved_at is null and owner_id is not null);
end;
$test$;

-- A backlog is admitted in bounded batches, with no duplicate episode.
create temporary table surge as select gen_random_uuid() id from generate_series(1,205);
insert into orders(id,user_id,restaurant_id,assigned_driver_id,dropoff_preference,status,delivered_at,fulfillment_type)
 select surge.id,f.buyer,f.venue,f.vehicle,'leave_at_door','delivered',now()-interval '1 hour','platform' from f,surge;
do $test$
begin
 perform private.sync_order_ops_exceptions();
 assert (select count(*)=200 from private.delivery_photo_reviews r join surge s on s.id=r.order_id);
 perform private.sync_order_ops_exceptions();
 assert (select count(*)=205 from private.delivery_photo_reviews r join surge s on s.id=r.order_id);
 assert (select count(*)=205 from private.order_ops_events e join surge s on s.id=e.order_id where e.event='opened');
end;
$test$;
rollback;
