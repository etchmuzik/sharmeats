-- One database round trip per Expo batch. Keep the existing single-attempt
-- authority for first-outcome wins, retry timing, ticket identity and rollup.
create function public.settle_promotion_attempts(p_message_id uuid, p_outcomes jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  matched integer;
  outcome record;
begin
  if jsonb_typeof(p_outcomes) is distinct from 'array' then
    raise check_violation using message = 'Expected an array of promotion outcomes';
  end if;
  if jsonb_array_length(p_outcomes) not between 1 and 100 or not exists (
    select from public.push_messages m where m.id = p_message_id
      and m.category = 'marketing' and m.event in ('campaign','cart_reminder','reorder_reminder')
  ) then
    raise check_violation using message = 'Invalid promotion batch';
  end if;

  -- Lock in a fixed order before settling the first attempt. Matching every
  -- submitted ID once rules out duplicates, missing IDs and crossed messages.
  perform a.id from public.push_attempts a
   where a.message_id = p_message_id
     and a.id in (select x.attempt_id from jsonb_to_recordset(p_outcomes) x(attempt_id uuid))
   order by a.id for update of a;
  get diagnostics matched = row_count;
  if matched <> jsonb_array_length(p_outcomes) then
    raise check_violation using message = 'Invalid promotion attempts';
  end if;

  for outcome in
    select * from jsonb_to_recordset(p_outcomes)
      x(attempt_id uuid, status text, ticket_id text, error_code text, error_detail text)
  loop
    if outcome.status is null then
      raise check_violation using message = 'Missing promotion outcome';
    end if;
    perform public.settle_push_attempt(outcome.attempt_id, outcome.status, outcome.ticket_id,
                                       outcome.error_code, outcome.error_detail);
  end loop;
end $$;
revoke all on function public.settle_promotion_attempts(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.settle_promotion_attempts(uuid,jsonb) to service_role;
notify pgrst,'reload schema';
