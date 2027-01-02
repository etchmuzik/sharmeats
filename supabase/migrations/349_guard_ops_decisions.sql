-- Compare the facts the operator saw while holding the same locks as the writers.
set local lock_timeout = '3s';

create function public.cancel_dispatch_order(
  p_order_id uuid, p_expected_status public.order_status_type, p_note text
) returns public.order_status_type
language plpgsql security definer set search_path = '' as $$
declare stage public.order_status_type;
begin
  if auth.uid() is null or coalesce(public.auth_role()::text, '') not in ('admin', 'dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode = '23514';
  end if;
  if p_expected_status is null then raise exception 'STATUS_REQUIRED' using errcode = '23514'; end if;
  select status into stage from public.orders where id = p_order_id for update;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = '23514'; end if;
  if stage is distinct from p_expected_status or stage in ('delivered', 'cancelled', 'rejected') then
    return stage;
  end if;
  -- Keep the deployed state machine, driver release, audit, and payment triggers.
  perform public.advance_order_status(p_order_id, 'cancelled', p_note);
  return 'cancelled';
end $$;
revoke all on function public.cancel_dispatch_order(uuid,public.order_status_type,text) from public, anon;
grant execute on function public.cancel_dispatch_order(uuid,public.order_status_type,text) to authenticated;

-- Require a last-seen customer message ID, or explicit null for a case with
-- no customer messages. Match the conversation's timestamp and ID ordering.
create function public.resolve_support_case(
  p_case_id uuid, p_resolution_code text, p_seen_message_id uuid, p_note text
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  customer uuid;
  c public.support_cases;
  latest uuid;
begin
  if actor is null or coalesce(public.auth_role()::text, '') not in ('admin', 'dispatcher') then
    raise exception 'NOT_AUTHORIZED' using errcode = '23514';
  end if;
  select customer_id into customer from public.support_cases where id = p_case_id;
  if not found then raise exception 'CASE_UNAVAILABLE' using errcode = '23514'; end if;
  -- Same lock order as customer reports (232) and staff replies (236).
  perform pg_advisory_xact_lock(hashtextextended('support:' || customer::text, 0));
  select * into c from public.support_cases where id = p_case_id and customer_id = customer for update;
  if not found then raise exception 'CASE_UNAVAILABLE' using errcode = '23514'; end if;
  if c.assigned_to is distinct from actor then raise exception 'CASE_OWNED' using errcode = '23514'; end if;
  select m.id into latest from public.support_messages m
    where m.user_id = customer and m.case_id = p_case_id and not m.from_support
    order by m.created_at desc, m.id desc limit 1;
  if latest is distinct from p_seen_message_id then raise exception 'NEW_MESSAGE' using errcode = '23514'; end if;
  -- Keep existing resolution validation, ownership, incident notes and replay semantics.
  perform public.resolve_support_case(p_case_id, p_resolution_code, p_note);
end $$;
revoke all on function public.resolve_support_case(uuid,text,text) from public, anon, authenticated;
revoke all on function public.resolve_support_case(uuid,text,uuid,text) from public, anon;
grant execute on function public.resolve_support_case(uuid,text,uuid,text) to authenticated;
notify pgrst, 'reload schema';
