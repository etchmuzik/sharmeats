-- The cook sees the result in the signed-in workspace. Keep the decision,
-- identity and application off the lock screen and out of notification data.
-- Deploy localized expo-push copy before enabling this producer.
-- Released after 325: the first approved service, or a decline, is the decision.
-- Undo: scripts/rollback-332-cook-review-notice.sql.
set local lock_timeout='3s';

alter table private.kitchen_providers add column review_notice_id uuid;

-- Use a fresh identity each time a pending application is reviewed. A retry
-- of the decision is a no-op. Reapplying invalidates even an in-flight retry.
create function private.kitchen_review_notice() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  new.review_notice_id := null;
  if old.status = 'pending' and new.status in ('approved','rejected')
     and new.owner_id is not null and private.kitchen_account_enabled(new.owner_id) then
    new.review_notice_id := gen_random_uuid();
    perform public.enqueue_push(
      p_event => 'kitchen_application_reviewed',
      p_recipient_user_ids => array[new.owner_id],
      p_idempotency_key => 'cook-review:' || new.review_notice_id,
      p_route => '/kitchens/provider',
      p_expires_in => interval '24 hours');
  end if;
  return new;
exception when others then
  -- Delivery is best effort. An outbox outage must never undo a review.
  new.review_notice_id := null;
  raise warning 'Cook review notification unavailable (%)',sqlstate;
  return new;
end $$;
revoke all on function private.kitchen_review_notice() from public,anon,authenticated,service_role;
create trigger kitchen_review_notice before update of status on private.kitchen_providers
  for each row when (old.status is distinct from new.status)
  execute function private.kitchen_review_notice();

-- Extend 302 without altering its booking checks, customer-only routing,
-- exact-token retries or the other event types added by later releases.
do $migration$
declare
  fn regprocedure;
  src text;
  anchor text;
begin
  foreach fn in array array[
    'private.kitchen_notice_route(text)'::regprocedure,
    'public.is_repeatable_order_push(text)'::regprocedure
  ] loop
    src := pg_get_functiondef(fn);
    anchor := $a$'kitchen_requested',$a$;
    if strpos(src,anchor)=0 then raise exception 'Unexpected notification mapping in %', fn; end if;
    execute replace(src,anchor,$a$'kitchen_application_reviewed',$a$ || anchor);
  end loop;

  src := pg_get_functiondef('private.push_surface_matches(text,uuid,text,uuid,text)'::regprocedure);
  anchor := $a$if private.kitchen_notice_route(ev) is not null then$a$;
  if strpos(src,anchor)=0 then raise exception 'Unexpected notification surface mapping'; end if;
  execute replace(src,anchor,$b$if ev='kitchen_application_reviewed' then
    return ref is null and surface='customer' and route='/kitchens/provider'
      and private.kitchen_account_enabled(uid)
      and exists(select from private.kitchen_providers p where p.owner_id=uid
        and p.status in ('approved','rejected') and p.review_notice_id is not null);
  end if;
  $b$ || anchor);

  src := pg_get_functiondef('private.kitchen_notice_current(public.push_messages,uuid)'::regprocedure);
  anchor := 'booking_id:=split_part';
  if strpos(src,anchor)=0 then raise exception 'Unexpected kitchen alert eligibility check'; end if;
  execute replace(src,anchor,$b$if m.event='kitchen_application_reviewed' then
    return m.expires_at>statement_timestamp() and exists(
      select from private.kitchen_providers p
      where p.owner_id=recipient and p.status in ('approved','rejected')
        and m.idempotency_key='cook-review:'||p.review_notice_id);
  end if;
  $b$ || anchor);
end $migration$;
