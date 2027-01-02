-- Follow-up tasks are separate from order assignment and case ownership.
-- Closing a reminder never resolves, refunds or otherwise mutates its source.
set local lock_timeout='4s';
create table if not exists private.ops_followups(
  id uuid primary key, kind text not null check(kind in ('order','rider','restaurant','support','shift')),
  subject_id uuid, label text not null, next_step text not null check(length(next_step) between 3 and 160),
  owner_id uuid not null, created_by uuid not null, due_at timestamptz not null,
  revision int not null default 1, closed_at timestamptz,
  check((kind='shift') = (subject_id is null))
);
create unique index if not exists ops_followups_open_record on private.ops_followups(kind,subject_id)
  where closed_at is null;
create index if not exists ops_followups_due on private.ops_followups(due_at,id) where closed_at is null;
create table if not exists private.ops_followup_events(
  task_id uuid references private.ops_followups(id), revision integer, actor uuid not null,
  owner_id uuid not null, due_at timestamptz not null, closed boolean not null,
  changed_at timestamptz not null default now(), primary key(task_id,revision)
);
alter table private.ops_followups enable row level security;
alter table private.ops_followup_events enable row level security;
revoke all on private.ops_followups,private.ops_followup_events from public,anon,authenticated,service_role;

create function private.shift_assignees(p_admin boolean)
returns table(id uuid,name text,admin boolean)
language sql stable security definer set search_path='' as $$
  select u.id,coalesce(nullif(u.display_name,''),'Operator')::text,u.role='admin'
  from public.users u
  where u.role in ('admin','dispatcher') and u.is_blocked is false
    and (u.role='admin' or (not p_admin and public.has_platform_capability(u.id,'dispatch_orders')))
    and public.has_verified_mfa_factor(u.id)
  order by u.display_name,u.id
$$;
revoke all on function private.shift_assignees(boolean) from public,anon,authenticated,service_role;

create function public.ops_handover(p_mine boolean,p_page int)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare admin_allowed boolean:=private.require_shift_operator(); result jsonb;
begin
  if p_page is null or p_page not between 0 and 100000 or p_mine is null then
    raise exception 'INVALID_FILTER' using errcode='23514';
  end if;
  with visible as materialized (
    select f.* from private.ops_followups f where closed_at is null
      and (admin_allowed or f.kind in ('order','rider'))
      and (not p_mine or f.owner_id=auth.uid())
  ), page as (
    select f.id,f.kind,f.subject_id,f.label,f.next_step,f.owner_id,f.due_at,f.revision,
      f.due_at<=now() overdue,(admin_allowed or auth.uid() in (f.owner_id,f.created_by)) can_edit
      from visible f order by f.due_at,f.id limit 12 offset p_page*12
  )
  select jsonb_build_object('total',(select count(*) from visible),
    'overdue',(select count(*) from visible where due_at<=now()),
    'items',coalesce((select jsonb_agg(p order by p.due_at,p.id) from page p),'[]'::jsonb),
    'staff',coalesce((select jsonb_agg(s) from private.shift_assignees(false) s),'[]'::jsonb))
  into result;
  return result;
end $$;

create function public.save_ops_handover(p_id uuid,p_revision integer,p_kind text,p_subject_id uuid,
  p_owner_id uuid,p_due_at timestamptz,p_next_step text,p_close boolean)
returns int language plpgsql security definer set search_path='' as $$
declare is_admin boolean:=private.require_shift_operator(); v_actor uuid:=auth.uid(); task private.ops_followups;
  title text; step text:=btrim(p_next_step);
begin
  if p_id is null or p_revision is null or p_revision<0 or p_close is null
    or coalesce(p_kind,'') not in ('order','rider','restaurant','support','shift')
    or (p_subject_id is null)<>(p_kind='shift') or (p_kind not in ('order','rider') and not is_admin) then
    raise exception 'INVALID_TASK' using errcode='23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ops-handover:'||p_id::text,0));
  select * into task from private.ops_followups where id=p_id for update;
  if found then
    if task.kind<>p_kind or task.subject_id is distinct from p_subject_id then
      raise exception 'TASK_NOT_AVAILABLE' using errcode='42501';
    end if;
    -- The previous owner can recover their exact receipt after reassignment.
    if task.revision=p_revision+1 and (task.closed_at is not null)=p_close
        and (p_close or (task.next_step=step and task.owner_id=p_owner_id and task.due_at=p_due_at))
        and exists(select from private.ops_followup_events e where e.task_id=p_id and e.revision=task.revision and e.actor=v_actor)
      then return task.revision; end if;
    if not is_admin and v_actor not in (task.owner_id,task.created_by) then
      raise exception 'TASK_NOT_AVAILABLE' using errcode='42501';
    end if;
    if task.revision<>p_revision or task.closed_at is not null then
      raise exception 'TASK_CHANGED' using errcode='23514';
    end if;
  elsif p_revision<>0 or p_close then
    raise exception 'TASK_CHANGED' using errcode='23514';
  end if;
  if p_close then
    update private.ops_followups set closed_at=now(),revision=revision+1 where id=p_id returning * into task;
  else
    if p_due_at is null or not isfinite(p_due_at) or p_due_at<=now() or coalesce(length(step),0) not between 3 and 160
      or not exists(select from private.shift_assignees(p_kind not in ('order','rider')) s where s.id=p_owner_id)
    then raise exception 'INVALID_FOLLOW_UP' using errcode='23514'; end if;
    if p_revision=0 then
      case p_kind
        when 'order' then select short_code into title from public.orders where id=p_subject_id;
        when 'restaurant' then select name into title from public.restaurants where id=p_subject_id and not private.is_removed('restaurant',id);
        when 'rider' then select name into title from public.drivers where id=p_subject_id and not private.is_removed('driver',id);
        when 'support' then select 'Support' into title from private.support_waiting w
          where coalesce(w.case_id,w.user_id)=p_subject_id;
        when 'shift' then title:='Shift';
      end case;
      if title is null then raise exception 'TASK_NOT_AVAILABLE' using errcode='23514'; end if;
      insert into private.ops_followups(id,kind,subject_id,label,next_step,owner_id,created_by,due_at)
        values(p_id,p_kind,p_subject_id,title,step,p_owner_id,v_actor,p_due_at) returning * into task;
    else
      update private.ops_followups set owner_id=p_owner_id,next_step=step,due_at=p_due_at,revision=revision+1
        where id=p_id returning * into task;
    end if;
  end if;
  insert into private.ops_followup_events(task_id,revision,actor,owner_id,due_at,closed)
    values(task.id,task.revision,v_actor,task.owner_id,task.due_at,p_close);
  return task.revision;
end $$;
revoke all on function public.ops_handover(boolean,int),public.save_ops_handover(uuid,int,text,uuid,uuid,timestamptz,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.ops_handover(boolean,int),public.save_ops_handover(uuid,int,text,uuid,uuid,timestamptz,text,boolean)
  to authenticated;
-- Open the correct page in the waiting inbox without exposing a customer ID in a URL.
create function public.ops_waiting_position(p_task uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if private.require_shift_operator() is not true then raise exception 'ADMIN_REQUIRED' using errcode='42501'; end if;
  return (
    with waiting as (
      select coalesce(w.case_id,w.user_id) subject,
        (row_number() over(order by (c.priority is not distinct from 'urgent') desc,w.since,w.user_id,w.case_id)-1)/25 page
      from private.support_waiting w left join public.support_cases c on c.id=w.case_id
    )
    select jsonb_build_object('subject',w.subject,'page',w.page)
      from waiting w join private.ops_followups f on f.subject_id=w.subject
      where f.id=p_task and f.kind='support' and f.closed_at is null
  );
end $$;
revoke all on function public.ops_waiting_position(uuid) from public,anon,authenticated,service_role;
grant execute on function public.ops_waiting_position(uuid) to authenticated;
notify pgrst,'reload schema';
