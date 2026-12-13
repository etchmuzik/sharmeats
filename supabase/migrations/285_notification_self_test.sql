-- One slot per account and app. Only an opaque, short-lived request ID
-- travels through pg_net. No order, inbox entry or marketing send is created.
create table private.notification_tests (
  user_id uuid not null references public.users(id) on delete cascade,
  app_surface text not null check (app_surface in ('customer','driver','restaurant')),
  token_id uuid not null,
  token_hash bytea not null,
  request_id uuid not null unique,
  requested_at timestamptz not null,
  claimed_at timestamptz,
  primary key (user_id,app_surface)
);
revoke all on private.notification_tests from public,anon,authenticated;
alter table private.notification_tests enable row level security;

create function public.request_notification_test(p_app_surface text,p_token text)
returns text language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  installation uuid;
  ticket uuid:=gen_random_uuid();
  endpoint text;
  headers jsonb;
  queued bigint;
begin
  if actor is null or not exists(select from auth.users a where a.id=actor and a.is_anonymous is false) then
    raise exception 'NOT_AUTHORIZED' using errcode='42501';
  end if;
  select t.id into installation
    from public.push_tokens t join public.users u on u.id=t.user_id
    where t.user_id=actor and not u.is_blocked and t.app_surface=p_app_surface
      and t.expo_project_id is not null and t.platform in ('ios','android')
      and t.token=p_token and t.token ~ '^(ExponentPushToken|ExpoPushToken)\[[^][[:space:]]+\]$';
  if not found then return 'unregistered'; end if;

  select value #>> '{}' into endpoint from public.platform_settings where key='functions_base_url';
  headers:=public.push_headers();
  if nullif(endpoint,'') is null or nullif(headers->>'x-internal-secret','') is null then
    return 'unavailable';
  end if;

  -- Concurrent clicks serialize on the unique key, even across devices.
  insert into private.notification_tests as prior
    (user_id,app_surface,token_id,token_hash,request_id,requested_at)
  values(actor,p_app_surface,installation,sha256(convert_to(p_token,'UTF8')),ticket,statement_timestamp())
  on conflict (user_id,app_surface) do update set
    token_id=excluded.token_id,token_hash=excluded.token_hash,request_id=excluded.request_id,
    requested_at=excluded.requested_at,claimed_at=null
  where prior.requested_at<=excluded.requested_at-interval '1 minute';
  if not found then return 'rate_limited'; end if;

  select net.http_post(url:=rtrim(endpoint,'/')||'/expo-push',
      body:=jsonb_build_object('mode','notification_test','requestId',ticket),
      headers:=headers) into queued;
  if queued is null then raise exception 'Notification test queue unavailable'; end if;
  return 'queued';
exception
  when insufficient_privilege then raise;
  -- A failed enqueue rolls back the slot so the user can try again.
  when others then return 'unavailable';
end $$;
revoke all on function public.request_notification_test(text,text) from public,anon,authenticated;
grant execute on function public.request_notification_test(text,text) to authenticated;

-- Consume once and recheck the exact binding at send time. An account
-- switch, device revocation or delayed request must never cause fan-out.
create function public.claim_notification_test(p_request_id uuid)
returns table(token text,app_surface text,locale text)
language sql security definer set search_path='' as $$
  with claimed as (
    update private.notification_tests n set claimed_at=statement_timestamp()
      where n.request_id=p_request_id and n.claimed_at is null
        and n.requested_at>statement_timestamp()-interval '45 seconds'
      returning n.*
  )
  select t.token,n.app_surface,u.locale::text
    from claimed n join public.users u on u.id=n.user_id and not u.is_blocked
    join auth.users a on a.id=n.user_id and a.is_anonymous is false
    join public.push_tokens t on t.id=n.token_id and t.user_id=n.user_id
      and t.app_surface=n.app_surface and t.expo_project_id is not null
      and t.platform in ('ios','android') and sha256(convert_to(t.token,'UTF8'))=n.token_hash
    where n.app_surface='customer'
       or (n.app_surface='driver' and (u.role='driver' or exists(select from public.drivers d where d.profile_id=u.id)))
       or (n.app_surface='restaurant' and (u.role='merchant_staff' or exists(select from public.merchant_staff s where s.profile_id=u.id)));
$$;
revoke all on function public.claim_notification_test(uuid) from public,anon,authenticated;
grant execute on function public.claim_notification_test(uuid) to service_role;

-- Report configuration only. Chat IDs and the bot URL never leave the server.
create function public.dispatch_kitchen_backup_status()
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  backup text;
  primary_chat text;
  endpoint text;
begin
  if auth.uid() is null or not coalesce(public.ops_can('dispatch_orders'),false) then
    raise exception 'NOT_AUTHORIZED' using errcode='42501';
  end if;
  select value #>> '{}' into backup from public.platform_settings where key='secret_kitchen_backup_chat_id';
  select value #>> '{}' into primary_chat from public.platform_settings where key='ops_alert_telegram_chat_id';
  select value #>> '{}' into endpoint from public.platform_settings where key='ops_alert_webhook_url';
  return coalesce(backup ~ '^-?[0-9]{1,20}$' and backup is distinct from primary_chat
    and endpoint like 'https://api.telegram.org/%',false);
end $$;
revoke all on function public.dispatch_kitchen_backup_status() from public,anon,authenticated;
grant execute on function public.dispatch_kitchen_backup_status() to authenticated;
notify pgrst,'reload schema';
