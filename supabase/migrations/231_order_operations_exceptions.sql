-- A missed restaurant acknowledgment or exhausted driver offers belong to
-- dispatch. A retry, overlapping watchdog symptom, or push failure must not
-- create a second customer support case or a second operational incident.
create table private.order_ops_exceptions (
  order_id uuid primary key references public.orders(id) on delete cascade,
  episode integer not null default 1 check (episode > 0),
  reasons text[] not null check (cardinality(reasons) > 0),
  opened_at timestamptz not null,
  response_due_at timestamptz not null,
  owner_id uuid references public.users(id) on delete set null,
  resolved_at timestamptz
);
create index order_ops_open_deadline_idx on private.order_ops_exceptions(response_due_at) where resolved_at is null;
create table private.order_ops_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references private.order_ops_exceptions(order_id) on delete cascade,
  episode integer not null,
  event text not null check (event in ('opened','conditions_changed','claimed','released','resolved','recovered')),
  actor_id uuid references public.users(id) on delete set null,
  reasons text[] not null,
  created_at timestamptz not null default now()
);
create index order_ops_events_order_idx on private.order_ops_events(order_id,created_at desc,id desc);
revoke all on private.order_ops_exceptions, private.order_ops_events from public, anon, authenticated;
revoke all on sequence private.order_ops_events_id_seq from public, anon, authenticated;
alter table private.order_ops_exceptions enable row level security;
alter table private.order_ops_events enable row level security;

insert into public.platform_settings(key,value) values ('order_exception_response_minutes','5'::jsonb)
  on conflict (key) do nothing;

-- An auto-accept timer records a system event with no actor. It keeps routing
-- moving, but cannot establish that the kitchen actually saw the ticket.
create function private.restaurant_ack_pending(p_order uuid,p_status text) returns boolean
language sql stable set search_path=public,pg_temp as $$
  select p_status='placed' or (p_status in ('accepted','preparing','ready')
    and exists(select 1 from public.order_status_events s where s.order_id=p_order and s.status='accepted' and s.actor_role is null)
    and not exists(select 1 from public.order_status_events s where s.order_id=p_order
      and s.status in ('accepted','preparing','ready') and s.actor_role in ('merchant_staff','admin','dispatcher')));
$$;
revoke all on function private.restaurant_ack_pending(uuid,text) from public,anon,authenticated;

create function private.order_ops_recovered(p_order uuid,p_reasons text[]) returns boolean
language sql stable set search_path=public,pg_temp as $$
  select (o.status in ('picked_up','out_for_delivery','delivered','cancelled','rejected')) or (
    (not ('restaurant_confirmation'=any(p_reasons)) or not private.restaurant_ack_pending(o.id,o.status::text))
    and (p_reasons=array['restaurant_confirmation'] or exists(
        select 1 from public.order_assignments a where a.order_id=o.id and a.driver_id=o.assigned_driver_id and a.status='accepted'
    ))) from public.orders o where o.id=p_order;
$$;
revoke all on function private.order_ops_recovered(uuid,text[]) from public,anon,authenticated;

create function private.audit_order_ops_exception() returns trigger language plpgsql set search_path=public,pg_temp as $$
declare action text;
begin
  if tg_op='INSERT' then action := 'opened';
  elsif old.episode <> new.episode then action := 'opened';
  elsif old.resolved_at is null and new.resolved_at is not null then
    action := case when auth.uid() is null then 'recovered' else 'resolved' end;
  elsif old.owner_id is distinct from new.owner_id then
    action := case when new.owner_id is null then 'released' else 'claimed' end;
  elsif old.reasons is distinct from new.reasons then action := 'conditions_changed';
  else return null; end if;
  insert into private.order_ops_events(order_id,episode,event,actor_id,reasons)
  values(new.order_id,new.episode,action,auth.uid(),new.reasons);
  return null;
end $$;
revoke all on function private.audit_order_ops_exception() from public,anon,authenticated;
create trigger order_ops_audit after insert or update on private.order_ops_exceptions
for each row execute function private.audit_order_ops_exception();

create function private.sync_order_ops_exceptions() returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  acknowledgment_window interval;
  response_window interval;
begin
  -- Skip only a concurrent sync. Operators lock one incident at a time.
  if not pg_try_advisory_xact_lock(hashtextextended('sharmeats:order-ops-exceptions',0)) then return; end if;
  select make_interval(mins=>greatest(1,coalesce((select (value #>> '{}')::int from public.platform_settings where key='dispatch_stuck_order_minutes'),10))),
         make_interval(mins=>greatest(1,coalesce((select (value #>> '{}')::int from public.platform_settings where key='order_exception_response_minutes'),5)))
    into acknowledgment_window,response_window;

  with symptoms as (
    select o.id as order_id, 'restaurant_confirmation'::text as shape, greatest(o.placed_at,o.scheduled_for)+acknowledgment_window as detected_at
      from public.orders o where o.status in ('placed','accepted','preparing','ready')
       and private.restaurant_ack_pending(o.id,o.status::text) and o.placed_at <= now()-acknowledgment_window
       and (o.scheduled_for is null or o.scheduled_for <= now()-acknowledgment_window)
       and (o.payment_method='cash_on_delivery' or o.payment_status='paid')
    union all
    select w.order_id,w.shape,
      case when w.shape='stale_offer' then now()-make_interval(secs=>(w.age_minutes::float8*60))+interval '15 minutes'
           else greatest(o.placed_at,o.scheduled_for)+interval '10 minutes' end
      from private.dispatch_stuck_rows() w join public.orders o on o.id=w.order_id
     where o.fulfillment_type='platform' and (o.scheduled_for is null or o.scheduled_for <= now()) and o.status in ('accepted','preparing','ready')
       and (o.payment_method='cash_on_delivery' or o.payment_status='paid')
       and not exists (select 1 from public.order_assignments a
         where a.order_id=o.id and a.driver_id=o.assigned_driver_id and a.status='accepted')
  ), candidates as (
    select order_id,array_agg(distinct shape order by shape) as reasons,least(min(detected_at),now()) as detected_at
      from symptoms group by order_id
  )
  insert into private.order_ops_exceptions as e(order_id,reasons,opened_at,response_due_at)
  select order_id,reasons,detected_at,detected_at+response_window from candidates order by order_id
  on conflict(order_id) do update set
    episode=case when e.resolved_at is null then e.episode else e.episode+1 end,
    opened_at=case when e.resolved_at is null then e.opened_at else now() end,
    response_due_at=case when e.resolved_at is null then e.response_due_at else now()+response_window end,
    owner_id=case when e.resolved_at is null then e.owner_id end,
    reasons=excluded.reasons,resolved_at=null
  where e.resolved_at is not null or e.reasons is distinct from excluded.reasons;

  update private.order_ops_exceptions e set resolved_at=now()
   where e.resolved_at is null and private.order_ops_recovered(e.order_id,e.reasons);
  update private.order_ops_exceptions e set owner_id=null
   where e.resolved_at is null and e.owner_id is not null and not exists
     (select 1 from public.users u where u.id=e.owner_id and u.role in ('admin','dispatcher'));
end $$;
revoke all on function private.sync_order_ops_exceptions() from public,anon,authenticated;

create function public.order_ops_exception_queue()
returns table(order_id uuid, episode int, reasons text[], opened_at timestamptz, response_due_at timestamptz,
  owner_name text, ownership text, admin_override boolean, short_code text, restaurant_name text, status text)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  if auth.uid() is null or coalesce(public.auth_role()::text,'') not in ('admin','dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  return query select e.order_id,e.episode,e.reasons,e.opened_at,e.response_due_at,u.display_name,
    case when e.owner_id is null then 'team' when e.owner_id=auth.uid() then 'mine' else 'colleague' end, public.auth_role()::text='admin',
    o.short_code::text,o.restaurant_name::text,o.status::text
    from private.order_ops_exceptions e join public.orders o on o.id=e.order_id left join public.users u on u.id=e.owner_id
   where e.resolved_at is null order by e.response_due_at,e.order_id;
end $$;

create function public.manage_order_ops_exception(p_order_id uuid,p_episode integer,p_action text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare
  caller uuid := auth.uid();
  role_name text := public.auth_role()::text;
  issue private.order_ops_exceptions;
begin
  if caller is null or coalesce(role_name,'') not in ('admin','dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  select * into issue from private.order_ops_exceptions where order_id=p_order_id for update;
  if not found or issue.episode is distinct from p_episode then raise exception 'EXCEPTION_CHANGED' using errcode='check_violation'; end if;
  if p_action='resolve' and issue.resolved_at is not null then return; end if;
  if issue.resolved_at is not null then raise exception 'EXCEPTION_CHANGED' using errcode='check_violation'; end if;
  case p_action
    when 'claim' then
      if issue.owner_id is not null and issue.owner_id <> caller then raise exception 'ALREADY_CLAIMED' using errcode='check_violation'; end if;
      if issue.owner_id is null then update private.order_ops_exceptions set owner_id=caller where order_id=p_order_id; end if;
    when 'release' then
      if issue.owner_id is not null and issue.owner_id <> caller and role_name <> 'admin' then
        raise exception 'NOT_OWNER' using errcode='check_violation'; end if;
      if issue.owner_id is not null then update private.order_ops_exceptions set owner_id=null where order_id=p_order_id; end if;
    when 'resolve' then
      if issue.owner_id is distinct from caller and role_name <> 'admin' then raise exception 'NOT_OWNER' using errcode='check_violation'; end if;
      if private.order_ops_recovered(p_order_id,issue.reasons) is not true then raise exception 'RECOVERY_NOT_CONFIRMED' using errcode='check_violation'; end if;
      update private.order_ops_exceptions set resolved_at=now() where order_id=p_order_id;
    else raise exception 'INVALID_ACTION' using errcode='check_violation';
  end case;
end $$;

create function public.order_ops_exception_history(p_order_id uuid)
returns table(source text,event text,happened_at timestamptz,actor text)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  if auth.uid() is null or coalesce(public.auth_role()::text,'') not in ('admin','dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  return query select h.* from (
    select 'exception'::text,e.event,e.created_at,u.display_name::text from private.order_ops_events e
      left join public.users u on u.id=e.actor_id where e.order_id=p_order_id
    union all select 'order'::text,s.status::text,s.created_at,s.actor_role::text
      from public.order_status_events s where s.order_id=p_order_id
  ) h order by 3 desc limit 100;
end $$;

create function public.get_my_order_recovery(p_order_id uuid)
returns table(stage text,opened_at timestamptz)
language sql stable security definer set search_path=public,pg_temp as $$
  select case when 'restaurant_confirmation'=any(e.reasons) and private.restaurant_ack_pending(o.id,o.status::text) then 'restaurant_confirmation' else 'driver_assignment' end,
    e.opened_at from private.order_ops_exceptions e join public.orders o on o.id=e.order_id
   where o.id=p_order_id and o.user_id=auth.uid() and e.resolved_at is null
     and not private.order_ops_recovered(o.id,e.reasons);
$$;

revoke all on function public.order_ops_exception_queue(),public.manage_order_ops_exception(uuid,int,text),
  public.order_ops_exception_history(uuid),public.get_my_order_recovery(uuid) from public,anon,authenticated;
grant execute on function public.order_ops_exception_queue(),public.manage_order_ops_exception(uuid,int,text),
  public.order_ops_exception_history(uuid),public.get_my_order_recovery(uuid) to authenticated;

-- Reconcile already-stalled live orders immediately; keep the independent
-- notification watchdog and its existing cooldown/alert channels in place.
select private.sync_order_ops_exceptions();
select cron.schedule('sharmeats-order-ops-exceptions','*/2 * * * *','select private.sync_order_ops_exceptions()');
