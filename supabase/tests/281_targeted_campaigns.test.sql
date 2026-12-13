\ir 280_action_fixture.sql
set plpgsql.check_asserts=on;
alter table users add column locale text default 'en';
alter table orders add column zone text, add column placed_at timestamptz default now();
alter table push_messages add column campaign_id uuid;
alter table notification_prefs add column marketing boolean default false,add column quiet boolean default false;
create table restaurants(id uuid primary key, is_active boolean,vertical_id text);
create function user_can_view_vertical(uuid,text) returns boolean language sql as $$ select $2='food' $$;
create function marketing_allowed(uuid) returns boolean language sql as $$
  select exists(select from public.notification_prefs where user_id=$1 and marketing and not quiet)
$$;
create table platform_settings(key text primary key,value jsonb);
create schema vault;
create table vault.decrypted_secrets(name text,decrypted_secret text);
create schema net;
create table net._http_response(id bigint primary key,status_code int);
create table net.requests(id bigserial,url text,body jsonb);
create function net.http_post(url text,body jsonb,headers jsonb) returns bigint language sql as $$
 insert into net.requests(url,body) values ($1,$2) returning id
$$;
create table push_campaigns(id uuid primary key default gen_random_uuid(),created_at timestamptz default now(),title text,body text,segment text,
  segment_param text,recipients int,sent_by uuid,delivery_status text,delivery_detail text,settled_at timestamptz,
  net_request_id bigint,suppressed_count int,suppressed_blocked int default 0,segment_size int,suppressed_no_consent int,
  suppressed_quiet_hours int,suppressed_no_token int,idempotency_key text);
create function send_push_campaign(text,text,text,text,boolean,text) returns void language sql as $$select$$;
\ir ../migrations/176_lifecycle_gates.sql
\ir ../migrations/281_targeted_campaigns.sql
insert into platform_settings values('functions_base_url','"https://example.invalid"');
update platform_settings set value='0' where key='lifecycle_holdout_pct';
insert into vault.decrypted_secrets values('push_internal_secret','fixture');
do $test$
declare sender uuid:=gen_random_uuid(); person uuid:=gen_random_uuid(); venue uuid:=gen_random_uuid();
  req jsonb; result record; replay record; user_id_arg uuid; idx int; token_id uuid; msg uuid; att uuid;
begin
  assert not has_function_privilege('authenticated','claim_campaign_push(uuid,uuid)','execute');
  assert not has_function_privilege('authenticated','reconcile_push_campaigns()','execute');
  assert not has_function_privilege('anon','send_push_campaign(text,text,text,text,boolean,text,text,text)','execute');
  insert into users(id,role) values(sender,'admin');
  insert into restaurants values(venue,true,'food');
  perform set_config('test.uid',sender::text,true);
  perform set_config('test.role','customer',true);
  begin
    perform send_push_campaign('A','B','all');
    raise exception 'customer sent campaign';
  exception when insufficient_privilege then null; end;
  perform set_config('test.role','admin',true);
  begin
    perform send_push_campaign('A','B','all',p_destination=>'/signin');
    raise exception 'untrusted route allowed';
  exception when check_violation then null; end;
  for idx in 0..6 loop
    user_id_arg:=case when idx=0 then person else gen_random_uuid() end;
    insert into users(id,locale,is_blocked) values(user_id_arg,case when idx=5 then 'ru' else 'ar' end,idx=6);
    insert into notification_prefs values(user_id_arg,false,idx<>1,idx=2);
    if idx=3 then insert into orders(id,user_id,status) values(gen_random_uuid(),user_id_arg,'preparing'); end if;
    if idx<>4 then
      insert into push_tokens(user_id,token,app_surface,expo_project_id)
        values(user_id_arg,'ExpoPushToken[device-'||idx||']','customer','d3628b78-b35a-4d15-a48a-c12b9579b682');
    end if;
  end loop;
  select * into strict result from send_push_campaign('A','B','all',null,true,'one','ar','/restaurant/'||venue);
  assert result.segment_size=5 and result.recipients=1 and result.suppressed_no_token=1
    and result.suppressed_quiet_hours=1 and result.suppressed_active_order=1 and result.suppressed_no_consent=1;
  assert not exists(select from net.requests) and not exists(select from lifecycle_sends) and not exists(select from push_campaigns);
  delete from vault.decrypted_secrets;
  select * into strict replay from send_push_campaign('A','B','all',null,false,'unconfigured','ar','/');
  assert replay.recipients=0 and exists(select from push_campaigns where id=replay.campaign_id and delivery_status='not_attempted');
  insert into vault.decrypted_secrets values('push_internal_secret','fixture');
  select * into strict replay from send_push_campaign('A','B','all',null,false,'unconfigured','ar','/');
  assert replay.recipients=0 and not exists(select from net.requests) and not exists(select from lifecycle_sends);
  select * into strict result from send_push_campaign('A','B','all',null,false,'one','ar','/restaurant/'||venue);
  select body into strict req from net.requests;
  assert req->>'campaignId'=result.campaign_id::text and req->>'route'='/restaurant/'||venue
    and req->'recipientUserIds'=to_jsonb(array[person]);
  select * into strict replay from send_push_campaign('A','B','all',null,false,'one','ar','/restaurant/'||venue);
  assert replay.campaign_id=result.campaign_id and (select count(*)=1 from net.requests);
  msg:=(req->>'messageId')::uuid;
  assert exists(select from lifecycle_sends where message_id=msg and user_id=person);
  assert not exists(select from claim_campaign_push(msg,gen_random_uuid()));
  assert exists(select from claim_campaign_push(msg,result.campaign_id) where recipient_user_ids=array[person] and custom_title='A');
  assert not exists(select from claim_campaign_push(msg,result.campaign_id));
  insert into net._http_response select id,null from net.requests;
  assert reconcile_push_campaigns()=1;
  assert (select delivery_status='unconfirmed' from push_campaigns where id=result.campaign_id);
  assert reconcile_push_campaigns()=0;
  -- A crashed worker that never recorded attempts can be reclaimed once.
  update push_messages set queued_at=now()-interval '11 minutes',edge_claimed_at=now()-interval '11 minutes' where id=msg;
  assert reclaim_stuck_push_messages()=1;
  assert dispatch_push_outbox()=1;
  select body into strict req from net.requests order by id desc limit 1;
  assert req->>'messageId'=msg::text and req->>'campaignId'=result.campaign_id::text and req->>'title'='A';
  assert exists(select from claim_campaign_push(msg,result.campaign_id));
  assert not exists(select from claim_campaign_push(msg,result.campaign_id));
  update push_messages set status='partly_failed' where id=msg;
  assert reconcile_push_campaigns()=1;
  assert (select delivery_status='partly_accepted' from push_campaigns where id=result.campaign_id);
  update push_messages set status='complete' where id=msg;
  assert reconcile_push_campaigns()=1;
  assert (select delivery_status='provider_accepted' from push_campaigns where id=result.campaign_id);
  assert reconcile_push_campaigns()=0;
  select * into strict replay from send_push_campaign('A','B','all',null,true,'two','ar','/');
  assert replay.recipients=0 and replay.suppressed_cap=1;
  update platform_settings set value='100' where key='lifecycle_holdout_pct';
  select * into strict replay from send_push_campaign('A','B','never_ordered',null,true,'three','ru','/browse');
  assert replay.recipients=0 and replay.suppressed_holdout=1;
  select id into strict token_id from push_tokens where user_id=person;
  update push_messages set status='partly_failed' where id=msg;
  insert into push_attempts(message_id,recipient_user_id,push_token_id,token_snapshot,status)
    values(msg,person,token_id,'ExpoPushToken[device-0]','processing') returning id into att;
  assert exists(select from scoped_push_retry_targets(array[att]) t where t.campaign_id=result.campaign_id);
  update push_messages set edge_claimed_at=null,status='processing' where id=msg;
  assert not exists(select from claim_campaign_push(msg,result.campaign_id));
  update push_messages set status='partly_failed' where id=msg;
  update restaurants set is_active=false;
  assert not exists(select from scoped_push_retry_targets(array[att]));
  update restaurants set is_active=true;
  update notification_prefs set marketing=false where user_id=person;
  assert not exists(select from scoped_push_retry_targets(array[att]));
  update notification_prefs set marketing=true where user_id=person;
  perform set_config('test.uid',person::text,true);
  assert my_unread_notification_count()=0;
  update push_attempts set status='provider_accepted';
  assert my_unread_notification_count()=1;
  insert into orders(id,user_id,status) values(gen_random_uuid(),person,'placed');
  assert my_unread_notification_count()=0;
  assert not exists(select from scoped_push_targets('reorder_reminder',null,null,array[person]));
end $test$;
rollback;
