-- Scope the case lookup in migration 184 and retain its ownership checks,
-- priority rules, SLA timestamps and urgent paging trigger.
alter table public.support_messages add column if not exists client_request_id uuid;
create unique index if not exists support_messages_client_request_idx
  on public.support_messages(user_id, client_request_id) where client_request_id is not null;

CREATE OR REPLACE FUNCTION public.open_support_case(p_reason_code text, p_order_id uuid DEFAULT NULL::uuid, p_message text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_id  uuid;
  v_fr_mins int;
  v_res_mins int;
  v_existing uuid;
begin
  if v_uid is null then
    raise exception 'AUTH_REQUIRED' using errcode = 'check_violation';
  end if;
  if p_reason_code is null or p_reason_code not in
     ('order_late','order_wrong','order_missing_items','food_quality','food_safety',
      'payment','refund','driver','app_issue','account','other') then
    raise exception 'INVALID_REASON' using errcode = 'check_violation';
  end if;
  -- An order id must belong to the CALLER. Without this check a customer could
  -- attach their case to a stranger's order and pull it into the operator view
  -- beside that order's details.
  if p_order_id is not null and not exists (
    select 1 from public.orders o where o.id = p_order_id and o.user_id = v_uid
  ) then
    raise exception 'ORDER_NOT_FOUND' using errcode = 'check_violation';
  end if;

  -- Serialize case creation and report retries for this customer. Different
  -- orders and food safety reports must reach their own queue entries.
  perform pg_advisory_xact_lock(hashtextextended('support:' || v_uid::text, 0));
  select id into v_existing from public.support_cases
   where customer_id = v_uid and status in ('open','waiting_customer','waiting_ops')
     and order_id is not distinct from p_order_id
     and (reason_code = p_reason_code or
          (p_order_id is null and reason_code <> 'food_safety' and p_reason_code <> 'food_safety'))
   order by opened_at desc, id limit 1 for update;
  if v_existing is not null then
    return v_existing;
  end if;

  select coalesce((value #>> '{}')::int, 60) into v_fr_mins
    from public.platform_settings where key = 'support_first_response_minutes';
  select coalesce((value #>> '{}')::int, 1440) into v_res_mins
    from public.platform_settings where key = 'support_resolution_minutes';

  insert into public.support_cases
    (customer_id, order_id, reason_code, first_response_due_at, resolution_due_at,
     priority)
  values
    (v_uid, p_order_id, p_reason_code,
     now() + make_interval(mins => coalesce(v_fr_mins, 60)),
     now() + make_interval(mins => coalesce(v_res_mins, 1440)),
     -- Money problems outrank everything else by default: a missing refund is
     -- not the same class of problem as a late meal.
     -- [mig 184] food_safety outranks even money: it pages the owner via the
     -- support_cases_urgent_page trigger and follows the incident procedure.
     case when p_reason_code = 'food_safety' then 'urgent'
          when p_reason_code in ('payment','refund') then 'high' else 'normal' end)
  returning id into v_id;

  insert into public.support_case_events (case_id, event, actor_id, metadata)
  values (v_id, 'opened', v_uid, jsonb_build_object('reason_code', p_reason_code));

  if p_message is not null and length(btrim(p_message)) > 0 then
    insert into public.support_messages (user_id, from_support, author_id, body, case_id)
    values (v_uid, false, v_uid, btrim(p_message), v_id);
    update public.support_cases set last_message_at = now() where id = v_id;
  end if;

  return v_id;
end;
$function$;

-- Grants unchanged by CREATE OR REPLACE, but restated per house rule 3.
revoke all on function public.open_support_case(text, uuid, text) from public, anon;
grant execute on function public.open_support_case(text, uuid, text) to authenticated;

-- An acknowledged message is the receipt for this submission. Replaying its
-- request id after the case closes still returns the original receipt.
create or replace function public.post_order_support_report(
  p_order_id uuid, p_reason_code text, p_message text, p_request_id uuid,
  p_case_id uuid default null
) returns public.support_messages
language plpgsql security definer set search_path = public, pg_temp
as $function$
declare
  v_user uuid := auth.uid();
  v_code text;
  v_body text;
  v_case uuid;
  v_message public.support_messages;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED' using errcode = '23514'; end if;
  if p_request_id is null or p_reason_code is null or p_reason_code not in
    ('order_late','order_wrong','order_missing_items','food_quality','food_safety','payment','refund','driver','other')
    or p_message is null or length(btrim(p_message)) not between 1 and 1800 then
    raise exception 'INVALID_REPORT' using errcode = '23514';
  end if;

  select short_code into v_code from public.orders where id = p_order_id and user_id = v_user;
  if not found then raise exception 'ORDER_NOT_FOUND' using errcode = '23514'; end if;
  v_body := '#' || v_code || chr(10) || btrim(p_message);

  perform pg_advisory_xact_lock(hashtextextended('support:' || v_user::text, 0));
  select * into v_message from public.support_messages
    where user_id = v_user and client_request_id = p_request_id;
  if found then
    if v_message.body is distinct from v_body
      or (p_case_id is not null and p_case_id is distinct from v_message.case_id)
      or not exists (select 1 from public.support_cases c where c.id = v_message.case_id
        and c.customer_id = v_user and c.order_id = p_order_id and c.reason_code = p_reason_code) then
      raise exception 'REQUEST_CHANGED' using errcode = '23514';
    end if;
    return v_message;
  end if;

  if p_case_id is null then
    v_case := public.open_support_case(p_reason_code, p_order_id, null);
  else
    select id into v_case from public.support_cases
      where id = p_case_id and customer_id = v_user and order_id = p_order_id
        and reason_code = p_reason_code and status in ('open','waiting_customer','waiting_ops')
      for update;
    if not found then raise exception 'CASE_UNAVAILABLE' using errcode = '23514'; end if;
  end if;

  insert into public.support_messages(user_id, from_support, author_id, body, case_id, client_request_id)
    values (v_user, false, v_user, v_body, v_case, p_request_id) returning * into v_message;
  update public.support_cases set last_message_at = now(),
    status = case when status = 'waiting_customer' then 'waiting_ops' else status end
    where id = v_case;
  return v_message;
end;
$function$;
revoke all on function public.post_order_support_report(uuid,text,text,uuid,uuid) from public, anon;
grant execute on function public.post_order_support_report(uuid,text,text,uuid,uuid) to authenticated;
