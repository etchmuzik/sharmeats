-- Give the support page one list of everyone still waiting for a person:
-- general chats and cases together, urgent first, then the longest wait.
-- Built on private.support_waiting from migration 311.
set local lock_timeout = '3s';

create function public.support_waiting_queue(p_offset integer default 0)
returns table(case_id uuid, customer_id uuid, customer_name text, order_code text, reason_code text, priority text, status text,
  owner_id uuid, owner_name text, response_due_at timestamptz, resolution_due_at timestamptz, first_responded_at timestamptz,
  resolution_code text, resolution_note text, unread bigint, last_body text, last_at timestamptz,
  waiting_since timestamptz, reply_due_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.auth_role()::text is distinct from 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = '23514'; end if;
  perform public.require_admin();
  if p_offset is null or p_offset < 0 then raise exception 'INVALID_FILTER' using errcode = '23514'; end if;
  return query
  with page as (
    select w.user_id, w.case_id as id, w.since, c.priority is not distinct from 'urgent' as urgent
      from private.support_waiting w left join public.support_cases c on c.id = w.case_id
     order by (c.priority is not distinct from 'urgent') desc, w.since, w.user_id, w.case_id
     limit 26 offset p_offset
  )
  select p.id, p.user_id, u.display_name, o.short_code, c.reason_code, c.priority, c.status, c.assigned_to, staff.display_name,
    c.first_response_due_at, c.resolution_due_at, c.first_responded_at, c.resolution_code, c.resolution_note,
    (select count(*) from public.support_messages m
      where m.user_id = p.user_id and m.case_id is not distinct from p.id and not m.from_support and m.read_at is null),
    -- What the customer said last, not an automatic reply.
    latest.body, latest.created_at, p.since, private.support_due_at(p.since)
  from page p
  join public.users u on u.id = p.user_id
  left join public.support_cases c on c.id = p.id
  left join public.users staff on staff.id = c.assigned_to
  left join public.orders o on o.id = c.order_id
  left join lateral (select m.body, m.created_at from public.support_messages m
    where m.user_id = p.user_id and m.case_id is not distinct from p.id and not m.from_support
    order by m.created_at desc, m.id desc limit 1) latest on true
  order by p.urgent desc, p.since, p.user_id, p.id;
end $$;
revoke all on function public.support_waiting_queue(integer) from public, anon;
grant execute on function public.support_waiting_queue(integer) to authenticated;

-- "Thanks!" needs no answer. Clears the wait only if nothing newer arrived than
-- the message the admin was looking at.
create function public.support_no_reply_needed(p_customer_id uuid, p_case_id uuid, p_seen_through timestamptz)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or public.auth_role()::text is distinct from 'admin' then
    raise exception 'NOT_AUTHORIZED' using errcode = '23514'; end if;
  perform public.require_admin();
  if p_customer_id is null or p_seen_through is null then
    raise exception 'INVALID_MESSAGES' using errcode = '23514'; end if;
  if p_case_id is not null and exists (select from public.support_cases c
      where c.id = p_case_id and c.first_responded_at is null and c.status not in ('resolved', 'closed')) then
    raise exception 'CASE_NEEDS_REPLY' using errcode = '23514'; end if;
  perform pg_advisory_xact_lock(hashtextextended('support:' || p_customer_id::text, 0));
  if exists (select from public.support_messages m
      where m.user_id = p_customer_id and m.case_id is not distinct from p_case_id
        and not m.from_support and m.created_at > p_seen_through) then
    return false;
  end if;
  delete from private.support_waiting w
    where w.user_id = p_customer_id and w.case_id is not distinct from p_case_id;
  return true;
end $$;
revoke all on function public.support_no_reply_needed(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.support_no_reply_needed(uuid, uuid, timestamptz) to authenticated;

notify pgrst, 'reload schema';
