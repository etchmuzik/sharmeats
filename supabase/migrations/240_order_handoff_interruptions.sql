-- A driver's report asks the appropriate party to respond. Reports never
-- change order status, settle money, or release an accepted assignment.
alter table public.orders add column handoff_issue_id uuid;
create table private.order_handoff_issues (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  assignment_id uuid not null,
  driver_id uuid not null,
  kind text not null check (kind in ('restaurant_closed','customer_unreachable')),
  reported_by uuid not null,
  reported_at timestamptz not null default clock_timestamp(),
  deadline_at timestamptz not null,
  response text check (response in ('available','need_help')),
  responded_at timestamptz,
  responded_by uuid,
  escalated_at timestamptz,
  resolved_at timestamptz,
  resolved_by uuid
);
create unique index order_handoff_one_open on private.order_handoff_issues(order_id) where resolved_at is null;
create index order_handoff_latest on private.order_handoff_issues(order_id, reported_at desc, id desc);
create index order_handoff_due on private.order_handoff_issues(deadline_at) where resolved_at is null;
create table private.order_handoff_report_keys (
  reporter uuid not null, request_id uuid not null,
  issue_id uuid not null references private.order_handoff_issues on delete cascade,
  primary key (reporter,request_id)
);
alter table private.order_handoff_issues enable row level security;
alter table private.order_handoff_report_keys enable row level security;
revoke all on private.order_handoff_issues, private.order_handoff_report_keys from public, anon, authenticated;

insert into public.platform_settings(key,value) values ('order_handoff_response_minutes','5')
  on conflict(key) do nothing;
create function private.handoff_response_window() returns interval language sql stable set search_path='' as $$
  select make_interval(mins => greatest(1, least(30, coalesce((select (value #>> '{}')::int
    from public.platform_settings where key='order_handoff_response_minutes'),5))));
$$;
create function private.handoff_stage(o public.orders, kind text) returns boolean language sql immutable set search_path='' as $$
  select coalesce(o.fulfillment_type='platform' and (o.payment_method='cash_on_delivery' or o.payment_status='paid') and
    case kind when 'restaurant_closed' then o.status in ('accepted','preparing','ready')
              when 'customer_unreachable' then o.status='out_for_delivery' else false end,false);
$$;
create function private.handoff_current(i private.order_handoff_issues,o public.orders)
returns boolean language sql stable set search_path='' as $$
  select private.handoff_stage(o,i.kind) and o.assigned_driver_id=i.driver_id and exists(
    select from public.order_assignments a where a.id=i.assignment_id and a.order_id=o.id and a.driver_id=i.driver_id and a.status='accepted');
$$;
create function private.handoff_escalated(i private.order_handoff_issues)
returns boolean language sql stable set search_path='' as $$
  select i.resolved_at is null and (i.escalated_at is not null or i.deadline_at <= statement_timestamp());
$$;
create function private.handoff_view(i private.order_handoff_issues,o public.orders)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  caller uuid := auth.uid();
  driver_actor boolean := false;
  respondent boolean := false;
  current_issue boolean;
  role_name text;
  state text;
  actions text[] := '{}';
begin
  select u.role::text into role_name from public.users u where u.id=caller and not u.is_blocked;
  if not found then return null; end if;
  current_issue := coalesce(private.handoff_current(i,o),false);
  driver_actor := i.reported_by=caller and current_issue and exists (
    select from public.drivers d where d.id=i.driver_id and d.profile_id=caller and d.is_active and d.is_verified);
  respondent := (i.kind='customer_unreachable' and o.user_id=caller)
    or (i.kind='restaurant_closed' and exists (select from public.merchant_staff s where s.restaurant_id=o.restaurant_id and s.profile_id=caller));
  if not coalesce(driver_actor or respondent or o.user_id=caller or role_name in ('admin','dispatcher'),false) then
    return null;
  end if;
  state := case when i.resolved_at is not null or not current_issue then 'resolved'
    when private.handoff_escalated(i) then 'escalated' when i.response='available' then 'contact_available'
    else 'awaiting_response' end;
  if state<>'resolved' then
    if respondent and i.response is null then actions := array['available','need_help']; end if;
    if driver_actor then
      actions := actions || array['contact_restored'];
      if state<>'escalated' then actions := actions || array['still_blocked']; end if;
    end if;
  end if;
  return jsonb_build_object('id',i.id,'order_id',o.id,'kind',i.kind,'status',state,'response',i.response,
    'reported_at',i.reported_at,'deadline_at',i.deadline_at,'responded_at',i.responded_at,'resolved_at',i.resolved_at,'actions',actions);
end $$;

create function public.get_order_handoff_issue(p_order_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select private.handoff_view(i,o) from private.order_handoff_issues i join public.orders o on o.id=i.order_id
  where o.id=p_order_id order by i.reported_at desc,i.id desc limit 1;
$$;

create function private.notify_handoff(i private.order_handoff_issues,o public.orders,event_name text,action_key text)
returns void language plpgsql set search_path='' as $$
declare targets uuid[]; route text;
begin
  case event_name
    when 'customer_handoff_request' then targets:=array[o.user_id]; route:='/order/'||o.id;
    when 'merchant_handoff_request' then
      select array_agg(distinct s.profile_id order by s.profile_id) into targets from public.merchant_staff s
        join public.users u on u.id=s.profile_id and not u.is_blocked where s.restaurant_id=o.restaurant_id;
      route:='/order/'||o.id;
    when 'driver_handoff_update' then targets:=array[i.reported_by]; route:='/job/'||o.id;
    else raise exception 'UNKNOWN_HANDOFF_EVENT';
  end case;
  if cardinality(targets)>0 then
    perform public.enqueue_push(p_event=>event_name,p_order_id=>o.id,p_recipient_user_ids=>targets,
      p_idempotency_key=>'handoff:'||i.id||':'||action_key,p_route=>route,p_expires_in=>interval '10 minutes');
  end if;
end $$;

create function public.report_order_handoff_issue(p_order_id uuid,p_kind text,p_request_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare o public.orders; i private.order_handoff_issues; assignment uuid; caller uuid:=auth.uid(); previous uuid;
begin
  if caller is null or p_request_id is null then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  if p_kind is null or p_kind not in ('restaurant_closed','customer_unreachable') then raise exception 'INVALID_HANDOFF_KIND' using errcode='23514'; end if;
  select ord.* into o from public.orders ord join public.drivers d on d.id=ord.assigned_driver_id
    join public.users u on u.id=d.profile_id and not u.is_blocked
    where ord.id=p_order_id and d.profile_id=caller and d.is_active and d.is_verified for update of ord;
  if not found then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  select a.id into assignment from public.order_assignments a where a.order_id=o.id and a.driver_id=o.assigned_driver_id
    and a.status='accepted' order by a.assigned_at desc,a.id limit 1 for share;
  if not found or not private.handoff_stage(o,p_kind) then raise exception 'HANDOFF_CHANGED' using errcode='23514'; end if;
  perform pg_advisory_xact_lock(hashtextextended(caller::text||p_request_id::text,0));
  select k.issue_id into previous from private.order_handoff_report_keys k where k.reporter=caller and k.request_id=p_request_id;
  if found then
    select * into strict i from private.order_handoff_issues where id=previous;
    if i.order_id<>o.id or i.kind<>p_kind or i.assignment_id<>assignment then raise exception 'HANDOFF_CHANGED' using errcode='23514'; end if;
    return private.handoff_view(i,o);
  end if;
  select * into i from private.order_handoff_issues where order_id=o.id and resolved_at is null for update;
  if found and not coalesce(private.handoff_current(i,o),false) then
    update private.order_handoff_issues set resolved_at=clock_timestamp() where id=i.id;
    i.id:=null;
  end if;
  if i.id is null then
    insert into private.order_handoff_issues(order_id,assignment_id,driver_id,kind,reported_by,deadline_at)
      values(o.id,assignment,o.assigned_driver_id,p_kind,caller,clock_timestamp()+private.handoff_response_window())
      returning * into i;
    update public.orders set handoff_issue_id=i.id where id=o.id;
    perform private.notify_handoff(i,o,case p_kind when 'restaurant_closed' then 'merchant_handoff_request' else 'customer_handoff_request' end,'request');
  end if;
  insert into private.order_handoff_report_keys values(caller,p_request_id,i.id);
  return private.handoff_view(i,o);
end $$;

create function public.respond_order_handoff_issue(p_issue_id uuid,p_action text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare o public.orders; i private.order_handoff_issues; caller uuid:=auth.uid(); view_json jsonb; at_time timestamptz;
begin
  if caller is null then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  select ord.* into o from private.order_handoff_issues report join public.orders ord on ord.id=report.order_id
    where report.id=p_issue_id for update of ord;
  if not found then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  select * into strict i from private.order_handoff_issues where id=p_issue_id for update;
  view_json:=private.handoff_view(i,o);
  if view_json is null then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
  if not coalesce(private.handoff_current(i,o),false) then raise exception 'HANDOFF_CHANGED' using errcode='23514'; end if;
  if (p_action=i.response and i.responded_by=caller) or (p_action='contact_restored' and i.resolved_by=caller) then return view_json; end if;
  if p_action='still_blocked' and i.reported_by=caller and private.handoff_escalated(i) then return view_json; end if;
  if p_action is null or not ((view_json->'actions') ? p_action) then raise exception 'HANDOFF_CHANGED' using errcode='23514'; end if;
  at_time:=clock_timestamp();
  if p_action in ('available','need_help') then
    update private.order_handoff_issues set response=p_action,responded_at=at_time,responded_by=caller,
      escalated_at=case when p_action='need_help' or deadline_at<=at_time then coalesce(escalated_at,at_time) else escalated_at end,
      deadline_at=case when p_action='available' and escalated_at is null and deadline_at>at_time
                       then at_time+private.handoff_response_window() else deadline_at end
      where id=i.id returning * into i;
    perform private.notify_handoff(i,o,'driver_handoff_update',p_action);
  elsif p_action='still_blocked' then
    update private.order_handoff_issues set escalated_at=coalesce(escalated_at,at_time) where id=i.id returning * into i;
  else
    update private.order_handoff_issues set resolved_at=at_time,resolved_by=caller where id=i.id returning * into i;
  end if;
  -- Emits a Realtime update for existing role subscriptions, including acknowledgments.
  update public.orders set handoff_issue_id=case when i.resolved_at is null then i.id end where id=o.id;
  if private.handoff_escalated(i) or i.resolved_at is not null then perform private.sync_order_ops_exceptions(); end if;
  return private.handoff_view(i,o);
end $$;

-- An open interruption prevents crossing the physical handoff. A deadline, a
-- claimed ops case, or a message saying someone is available cannot cross it.
create function private.guard_order_handoff() returns trigger
language plpgsql security definer set search_path='' as $$
declare i private.order_handoff_issues;
begin
  if old.handoff_issue_id is null then return new; end if;
  select * into i from private.order_handoff_issues where id=old.handoff_issue_id and resolved_at is null for update;
  if not found then new.handoff_issue_id:=null; return new; end if;
  if new.status is distinct from old.status and
    ((i.kind='restaurant_closed' and new.status in ('picked_up','out_for_delivery','delivered'))
     or (i.kind='customer_unreachable' and new.status='delivered'))
    or (old.payment_method='cash_on_delivery' and new.payment_status='paid' and old.payment_status is distinct from new.payment_status)
    or (i.kind='customer_unreachable' and old.status='out_for_delivery' and new.assigned_driver_id is distinct from old.assigned_driver_id
        and new.status not in ('cancelled','rejected')) then
    raise exception 'HANDOFF_CONTACT_REQUIRED' using errcode='23514';
  end if;
  if new.assigned_driver_id is distinct from old.assigned_driver_id or not private.handoff_stage(new,i.kind) then
    update private.order_handoff_issues set resolved_at=clock_timestamp() where id=i.id;
    new.handoff_issue_id:=null;
  end if;
  return new;
end $$;
create trigger guard_order_handoff before update of status,assigned_driver_id,payment_status on public.orders
for each row execute function private.guard_order_handoff();

-- The existing cron owns the retry and deadline cadence. Reuse its incident
-- key, owner, episode and history when restaurant/dispatch symptoms overlap.
do $migration$
declare
  definition text:=pg_get_functiondef('private.sync_order_ops_exceptions()'::regprocedure);
  anchor text:='  ), candidates as (';
  recovered text:=pg_get_functiondef('private.order_ops_recovered(uuid,text[])'::regprocedure);
  exclusion text:='select private.item_recovery_issue(o) is null and (';
  customer_view text:=pg_get_functiondef('public.get_my_order_recovery(uuid)'::regprocedure);
  customer_anchor text:='and not private.order_ops_recovered(o.id,e.reasons);';
begin
  if strpos(definition,anchor)=0 or strpos(recovered,exclusion)=0 or strpos(customer_view,customer_anchor)=0 then raise exception 'Unknown order incident authority'; end if;
  -- The customer has a separate, actionable interruption banner. A pure handoff
  -- incident must not appear a second time as a driver-assignment failure.
  execute replace(customer_view,customer_anchor,
    'and exists(select from unnest(e.reasons) reason where reason not in (''customer_unreachable'',''restaurant_closed'')) '||customer_anchor);
  execute replace(definition,anchor,$symptoms$    union all
    select i.order_id,i.kind,coalesce(i.escalated_at,i.deadline_at)
    from private.order_handoff_issues i join public.orders o on o.id=i.order_id
    where private.handoff_escalated(i) and private.handoff_current(i,o)
$symptoms$||anchor);
  recovered:=replace(recovered,exclusion,'select not exists(select from private.order_handoff_issues i
    where i.order_id=o.id and private.handoff_escalated(i) and private.handoff_current(i,o))
    and private.item_recovery_issue(o) is null and (');
  execute replace(recovered,'''item_refund_review'',''item_cancelled''','''item_refund_review'',''item_cancelled'',''customer_unreachable'',''restaurant_closed''');
end;
$migration$;

-- Preserve an existing owner's claim. For a new escalation prefer the
-- least-loaded enabled dispatcher, then an enabled admin. With no eligible
-- person the dispatch team's queue still has the response deadline.
create function private.assign_handoff_ops_owner() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.owner_id is not null or new.resolved_at is not null or not (new.reasons && array['customer_unreachable','restaurant_closed'])
    then return new; end if;
  if tg_op='UPDATE' and old.resolved_at is null and old.reasons && array['customer_unreachable','restaurant_closed'] then return new; end if;
  select u.id into new.owner_id from public.users u where u.role in ('dispatcher','admin') and not u.is_blocked
    order by (u.role='dispatcher') desc,
      (select count(*) from private.order_ops_exceptions e where e.owner_id=u.id and e.resolved_at is null),u.id limit 1;
  return new;
end $$;
create trigger assign_handoff_ops_owner before insert or update of reasons,episode on private.order_ops_exceptions
for each row execute function private.assign_handoff_ops_owner();

do $migration$
declare definition text:=pg_get_functiondef('public.order_ops_exception_history(uuid)'::regprocedure);
 anchor text:='  ) h order by 3 desc limit 100;';
begin
 if strpos(definition,anchor)=0 then raise exception 'Unknown order incident timeline'; end if;
 execute replace(definition,anchor,$history$    union all
    select 'handoff'::text,events.event,events.at_time,u.display_name::text
    from private.order_handoff_issues i cross join lateral (values
      (i.kind,i.reported_at,i.reported_by),
      ('handoff_'||i.response,i.responded_at,i.responded_by),
      ('handoff_contact_restored',i.resolved_at,i.resolved_by)
    ) events(event,at_time,actor_id)
    left join public.users u on u.id=events.actor_id where i.order_id=p_order_id and events.at_time is not null
      and events.actor_id is not null
$history$||anchor);
end;
$migration$;
revoke all on function private.handoff_response_window(),private.handoff_stage(public.orders,text),
  private.handoff_current(private.order_handoff_issues,public.orders),private.handoff_escalated(private.order_handoff_issues),
  private.handoff_view(private.order_handoff_issues,public.orders),private.notify_handoff(private.order_handoff_issues,public.orders,text,text),
  private.guard_order_handoff(),private.assign_handoff_ops_owner() from public,anon,authenticated;
revoke all on function public.get_order_handoff_issue(uuid),public.report_order_handoff_issue(uuid,text,uuid),
  public.respond_order_handoff_issue(uuid,text) from public,anon;
grant execute on function public.get_order_handoff_issue(uuid),public.report_order_handoff_issue(uuid,text,uuid),
  public.respond_order_handoff_issue(uuid,text) to authenticated;
