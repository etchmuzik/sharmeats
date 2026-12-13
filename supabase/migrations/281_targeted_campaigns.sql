-- Recheck current consent, quiet hours and active orders at the last token
-- lookup. scoped_push_retry_targets calls this same function on every retry.
-- An earlier preview or a valid transaction alert is never marketing consent.
create function private.can_receive_promotion(uid uuid, destination text)
returns boolean language sql stable set search_path='' as $$
  select public.marketing_allowed(uid)
     and exists(select from public.users u where u.id=uid and u.role='customer' and not u.is_blocked)
     and not exists(select from public.orders o where o.user_id=uid and o.status not in ('delivered','cancelled','rejected'))
     and (destination is null or destination not like '/restaurant/%' or exists (
       select from public.restaurants r where r.id::text=substr(destination,13) and r.is_active
         and public.user_can_view_vertical(uid,r.vertical_id::text)));
$$;
revoke all on function private.can_receive_promotion(uuid,text) from public,anon,authenticated;

do $guard$
declare
  src text:=pg_get_functiondef('public.scoped_push_targets(text,uuid,text,uuid[])'::regprocedure);
  anchor text:='where t.user_id=any(p_user_ids)';
  routine regprocedure;
begin
  if strpos(src,anchor)=0 then raise exception 'Unknown token scope definition'; end if;
  execute replace(src,anchor,anchor||$gate$
     and (p_event not in ('campaign','cart_reminder','reorder_reminder')
          or private.can_receive_promotion(t.user_id,p_route))$gate$);

  -- A broadcast can succeed on one device while every attempt for a
  -- different customer fails. Never use the overall status as their receipt.
  anchor:='and m.retain_until > now()';
  foreach routine in array array['public.my_notification_inbox(integer,timestamptz,uuid)'::regprocedure,
                           'public.my_unread_notification_count()'::regprocedure] loop
    src:=pg_get_functiondef(routine);
    if strpos(src,anchor)=0 then raise exception 'Unknown inbox definition'; end if;
    -- A broadcast's first open belongs to one person, never to all recipients.
    src:=replace(src,'m.queued_at, m.opened_at, r.read_at',
      'm.queued_at, case when cardinality(m.recipient_user_ids)=1 then m.opened_at end, r.read_at');
    execute replace(src,anchor,anchor||$gate$
      and (m.event not in ('campaign','cart_reminder','reorder_reminder') or (
        private.can_receive_promotion((select auth.uid()),m.route)
        and exists(select from public.push_attempts a where a.message_id=m.id
                    and a.recipient_user_id=(select auth.uid()) and a.status in ('expo_accepted','provider_accepted'))))$gate$);
  end loop;
end $guard$;

-- Preserve the campaign identity and expiry on retries from the durable row,
-- even when the original worker did not include them in the retry envelope.
drop function public.scoped_push_retry_targets(uuid[]);
create function public.scoped_push_retry_targets(p_attempt_ids uuid[])
returns table(attempt_id uuid,message_id uuid,token text,user_id uuid,expo_project_id uuid,
              campaign_id uuid,expires_at timestamptz)
language sql stable security definer set search_path='' as $$
  select a.id,m.id,t.token,t.user_id,t.expo_project_id,m.campaign_id,m.expires_at
    from public.push_attempts a join public.push_messages m on m.id=a.message_id
    cross join lateral public.scoped_push_targets(m.event,m.order_id,m.route,array[a.recipient_user_id]) t
   where a.id=any(p_attempt_ids) and a.status='processing' and m.expires_at>statement_timestamp()
     and t.token=a.token_snapshot and t.id=a.push_token_id;
$$;
revoke all on function public.scoped_push_retry_targets(uuid[]) from public,anon,authenticated;
grant execute on function public.scoped_push_retry_targets(uuid[]) to service_role;

-- Recovered broadcasts still belong to their original campaign.
do $recover$
declare
  src text:=pg_get_functiondef('public.dispatch_push_outbox(integer)'::regprocedure);
  fields text:='returning m.id, m.event, m.order_id, m.recipient_user_ids,';
  payload text:=$key$'messageId',        r.id::text,$key$;
begin
  if strpos(src,fields)=0 or strpos(src,payload)=0 then raise exception 'Unknown outbox dispatcher'; end if;
  execute replace(replace(src,fields,fields||' m.campaign_id,'),payload,payload||$id$ 'campaignId', r.campaign_id,$id$);
end $recover$;

alter table public.push_campaigns
  add column destination text not null default '/',
  add column target_locale text,
  add column suppressed_active_order integer not null default 0,
  add column suppressed_cap integer not null default 0,
  add column suppressed_holdout integer not null default 0;

-- Extend the 148/164 contract with defaulted parameters so existing clients
-- still resolve exactly one signature. Accept only destinations the app allows.
drop function public.send_push_campaign(text,text,text,text,boolean,text);
create function public.send_push_campaign(
  p_title text, p_body text, p_segment text, p_segment_param text default null,
  p_dry_run boolean default false, p_idempotency_key text default null,
  p_locale text default null, p_destination text default '/'
)
returns table (campaign_id uuid,segment_size int,recipients int,suppressed_no_consent int,
  suppressed_quiet_hours int,suppressed_no_token int,dry_run boolean,
  suppressed_active_order int,suppressed_cap int,suppressed_holdout int)
language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  previous public.push_campaigns;
  age_days int;
  audience uuid[];
  controls uuid[];
  base text;
  secret text;
  request_id bigint;
  available boolean;
begin
  if actor is null or public.auth_role()::text is distinct from 'admin'
     or not exists(select from public.users where id=actor and not is_blocked) then
    raise exception 'NOT_AUTHORIZED' using errcode='42501';
  end if;
  dry_run:=coalesce(p_dry_run,false);
  if not dry_run then
    -- Serialize manual sends through budget reservation and idempotency lookup.
    perform pg_advisory_xact_lock(hashtextextended('sharmeats:manual-campaign',0));
    select * into previous from public.push_campaigns c
      where c.sent_by=actor and c.idempotency_key=p_idempotency_key;
    if found then
      return query select previous.id,previous.segment_size,case when previous.delivery_status='not_attempted' then 0 else previous.recipients end,previous.suppressed_no_consent,
        previous.suppressed_quiet_hours,previous.suppressed_no_token,false,previous.suppressed_active_order,
        previous.suppressed_cap,previous.suppressed_holdout;
      return;
    end if;
  end if;
  if coalesce(length(btrim(p_title)),0) not between 1 and 80
    or coalesce(length(btrim(p_body)),0) not between 1 and 180 then
    raise exception 'INVALID_CAMPAIGN_COPY' using errcode='23514';
  end if;
  if p_segment is null or p_segment not in ('all','lapsed','never_ordered','zone')
    or (p_segment='zone' and nullif(btrim(p_segment_param),'') is null)
    or p_locale not in ('en','ar','ru','de','it') then
    raise exception 'INVALID_SEGMENT' using errcode='23514';
  end if;
  if p_segment='lapsed' then
    age_days:=coalesce(nullif(btrim(p_segment_param),'')::int,30);
    if age_days not between 1 and 3650 then raise exception 'INVALID_DAYS' using errcode='23514'; end if;
  end if;
  if p_destination is null or (p_destination not in ('/','/browse','/saved','/rewards') and not exists (
    select from public.restaurants r where r.is_active and p_destination='/restaurant/'||r.id)) then
    raise exception 'INVALID_DESTINATION' using errcode='23514';
  end if;

  -- One classification for both preview and send. The lifecycle gate supplies
  -- the existing opt-in policy, active-order hold, weekly caps and control group.
  with segment_members as materialized (
    select u.id from public.users u where u.role='customer' and not u.is_blocked
      and (p_locale is null or coalesce(nullif(left(lower(u.locale::text),2),''),'en')=p_locale)
      and case p_segment
        when 'all' then true
        when 'never_ordered' then not exists(select from public.orders o where o.user_id=u.id)
        when 'zone' then exists(select from public.orders o where o.user_id=u.id and o.zone::text=p_segment_param)
        when 'lapsed' then (select max(o.placed_at) from public.orders o where o.user_id=u.id)<now()-make_interval(days=>age_days)
      end
  ), classified as materialized (
    select s.id,case
      when not g.allowed and g.reason<>'holdout' then g.reason
      when not exists (select from public.scoped_push_targets('campaign',null,p_destination,array[s.id]) t
                        where t.token ~ '^(ExponentPushToken|ExpoPushToken)\[[^][[:space:]]+\]$') then 'no_token'
      when g.allowed then 'send' else 'holdout' end as reason
    from segment_members s cross join lateral public.lifecycle_eligible(s.id,'campaign') g
  )
  select count(*),count(*) filter(where reason='send'),count(*) filter(where reason='no_consent'),
    count(*) filter(where reason='quiet_hours'),count(*) filter(where reason='no_token'),
    count(*) filter(where reason='active_order'),count(*) filter(where reason in ('global_cap','event_cap')),
    count(*) filter(where reason='holdout'),array_agg(id order by id) filter(where reason='send'),
    array_agg(id) filter(where reason='holdout')
  into segment_size,recipients,suppressed_no_consent,suppressed_quiet_hours,suppressed_no_token,
    suppressed_active_order,suppressed_cap,suppressed_holdout,audience,controls from classified;
  if dry_run then return next; return; end if;

  select value #>> '{}' into base from public.platform_settings where key='functions_base_url';
  begin
    select decrypted_secret into secret from vault.decrypted_secrets where name='push_internal_secret';
  exception when others then secret:=null;
  end;
  available:=recipients>0 and nullif(base,'') is not null and nullif(secret,'') is not null;
  insert into public.push_campaigns(title,body,segment,segment_param,recipients,sent_by,delivery_status,
    suppressed_count,segment_size,suppressed_no_consent,suppressed_quiet_hours,suppressed_no_token,
    suppressed_active_order,suppressed_cap,suppressed_holdout,idempotency_key,target_locale,destination,
    delivery_detail,settled_at)
  values(btrim(p_title),btrim(p_body),p_segment,p_segment_param,recipients,actor,
    case when available then 'dispatched' else 'not_attempted' end,segment_size-recipients,
    segment_size,suppressed_no_consent,suppressed_quiet_hours,suppressed_no_token,
    suppressed_active_order,suppressed_cap,suppressed_holdout,p_idempotency_key,p_locale,p_destination,
    case when recipients=0 then 'No eligible devices.' when not available then 'Push service is not configured.' end,
    case when not available then now() end)
  returning id into campaign_id;

  if available then
    insert into public.lifecycle_sends(user_id,lifecycle_event,subject_id,would_send,holdout_group,mode)
      select uid,'campaign',campaign_id,true,'treatment','live' from unnest(audience) uid;
    insert into public.lifecycle_sends(user_id,lifecycle_event,subject_id,would_send,suppression_reason,holdout_group,mode)
      select uid,'campaign',campaign_id,false,'holdout','control','live' from unnest(controls) uid;
    select net.http_post(url:=base||'/expo-push',
      body:=jsonb_build_object('event','campaign','campaignId',campaign_id,'route',p_destination,
        'title',btrim(p_title),'body',btrim(p_body),'recipientUserIds',audience),
      headers:=jsonb_build_object('Content-Type','application/json','x-internal-secret',secret))
      into request_id;
    update public.push_campaigns set net_request_id=request_id where id=campaign_id;
  else
    -- Do not present an unconfigured transport to operators as queued.
    recipients:=0;
  end if;
  return next;
end $$;
revoke all on function public.send_push_campaign(text,text,text,text,boolean,text,text,text) from public,anon,authenticated;
grant execute on function public.send_push_campaign(text,text,text,text,boolean,text,text,text) to authenticated;
notify pgrst,'reload schema';
