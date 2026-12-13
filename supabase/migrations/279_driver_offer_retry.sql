-- The normal first retry waits 45–75 seconds. A rider offer can expire in 45.
-- Only an explicit rate rejection gets a second attempt, never a lost response,
-- a missing ticket, a receipt after acceptance, or a second rejection.
create function private.limit_driver_offer_retry() returns trigger
language plpgsql set search_path = '' as $$
declare
  deadline timestamptz;
begin
  select m.expires_at into deadline from public.push_messages m
   where m.id = new.message_id and m.event = 'new_offer';
  if not found then return new; end if;

  if old.status = 'processing' and old.delivery_send_started_at is not null
     and old.expo_ticket_id is null and new.expo_ticket_id is null
     and new.attempt_no = 1 and new.error_code in ('HTTP_429', 'MessageRateExceeded')
     and deadline > clock_timestamp() + interval '7 seconds' then
    new.next_attempt_at := clock_timestamp() + interval '2 seconds';
  else
    new.status := 'permanent_failed';
    new.next_attempt_at := null;
    new.settled_at := clock_timestamp();
  end if;
  return new;
end $$;
revoke all on function private.limit_driver_offer_retry() from public, anon, authenticated;
create trigger limit_driver_offer_retry before update of status on public.push_attempts
for each row when (new.status = 'retryable_failed')
execute function private.limit_driver_offer_retry();

-- Make the exact same checks for the immediate retry and a competing cron
-- claim. In particular, an old in-flight job must not replay an ambiguous
-- pre-migration failure. A kitchen hold or rider suspension blocks acceptance.
do $migration$
declare
  body text := pg_get_functiondef('public.prepare_driver_offer_push(uuid,uuid[])'::regprocedure);
  anchor text := 'and d.profile_id = candidate.recipient_user_id and t.token = candidate.token_snapshot';
begin
  if (length(body)-length(replace(body,anchor,''))) / length(anchor) <> 1 then
    raise exception 'Unexpected driver offer preparation authority';
  end if;
  execute replace(body,anchor,anchor || $guard$
       and d.is_verified and d.is_active and o.item_recovery_id is null
       and (candidate.attempt_no = 1 or (
         candidate.attempt_no = 2 and a.offer_expires_at > clock_timestamp() + interval '5 seconds'
         and exists (
           select from public.push_attempts prev
           join public.push_messages orig on orig.id = prev.message_id
           where prev.message_id = candidate.message_id and prev.push_token_id = candidate.push_token_id
             and prev.token_snapshot = candidate.token_snapshot and prev.recipient_user_id = candidate.recipient_user_id
             and prev.attempt_no = 1 and prev.delivery_send_started_at is not null
             and prev.status = 'retryable_failed' and prev.expo_ticket_id is null
             and prev.error_code in ('HTTP_429', 'MessageRateExceeded') and prev.next_attempt_at <= clock_timestamp()
             and orig.expires_at > clock_timestamp() + interval '5 seconds'
         )
       ))$guard$);
end $migration$;
revoke all on function public.prepare_driver_offer_push(uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.prepare_driver_offer_push(uuid,uuid[]) to service_role;

-- The worker waits outside Postgres, then claims only the rejected tokens in
-- its own batch. Share row locking, unique attempt identity and latest-only
-- semantics with claim_push_retries, which can win the race if cron wakes up.
create function public.claim_driver_offer_retries(p_attempt_ids uuid[])
returns table (
  attempt_id uuid, message_id uuid, event text, order_id uuid, recipient_user_id uuid,
  token text, attempt_no smallint, offer_expires_at timestamptz, assignment_id uuid
) language plpgsql security definer set search_path = '' as $$
declare
  claimed uuid[];
begin
  if coalesce(cardinality(p_attempt_ids), 0) not between 1 and 100 then return; end if;

  with candidates as materialized (
    select a.message_id, a.push_token_id, a.token_snapshot, a.recipient_user_id
      from public.push_attempts a
      join public.push_messages m on m.id = a.message_id
     where a.id = any(p_attempt_ids) and a.attempt_no = 1
       and a.status = 'retryable_failed' and a.delivery_send_started_at is not null
       and a.error_code in ('HTTP_429', 'MessageRateExceeded') and a.expo_ticket_id is null
       and a.push_token_id is not null and a.next_attempt_at <= clock_timestamp()
       and m.event = 'new_offer' and m.offer_assignment_id is not null
       and m.status in ('processing','partly_failed','failed')
       and m.expires_at > clock_timestamp() + interval '5 seconds'
       and not exists (select from public.push_attempts newer
         where newer.message_id = a.message_id and newer.push_token_id = a.push_token_id
           and newer.attempt_no > 1)
     order by a.id for update of a skip locked
  ), appended as (
    insert into public.push_attempts as a (message_id, push_token_id, token_snapshot,
                                           recipient_user_id, attempt_no, status, claimed_at)
    select c.message_id, c.push_token_id, c.token_snapshot, c.recipient_user_id,
           2, 'processing', clock_timestamp() from candidates c
    on conflict do nothing returning a.id
  )
  select array_agg(id) into claimed from appended;

  if claimed is null then return; end if;
  update public.push_messages m set status = 'processing', settled_at = null
   where m.id in (select a.message_id from public.push_attempts a where a.id = any(claimed));

  -- This existing authority reserves each send once and rechecks the exact
  -- assignment (even a re-offer to the same rider has a new ID), order, app,
  -- account, driver, token ID, token value, and live expiry before returning.
  return query select * from public.prepare_driver_offer_push(null, claimed);
end $$;
revoke all on function public.claim_driver_offer_retries(uuid[]) from public, anon, authenticated;
grant execute on function public.claim_driver_offer_retries(uuid[]) to service_role;
notify pgrst, 'reload schema';
