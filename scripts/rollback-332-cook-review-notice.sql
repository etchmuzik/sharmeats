-- Undo 332. New decisions stop alerting cooks and chefs. An alert already
-- waiting is not sent, because its event no longer has a route.
-- Applications, approvals and booking alerts stay as they are. The expo-push
-- copy can stay deployed: nothing uses it without 332.
set local lock_timeout='3s';
drop trigger if exists kitchen_review_notice on private.kitchen_providers;
drop function if exists private.kitchen_review_notice();

do $undo$
declare
  step record; src text;
begin
  for step in select * from (values
    ('private.kitchen_notice_route(text)', $a$'kitchen_application_reviewed',$a$),
    ('public.is_repeatable_order_push(text)', $a$'kitchen_application_reviewed',$a$),
    ('private.push_surface_matches(text,uuid,text,uuid,text)', $b$if ev='kitchen_application_reviewed' then
    return ref is null and surface='customer' and route='/kitchens/provider'
      and private.kitchen_account_enabled(uid)
      and exists(select from private.kitchen_providers p where p.owner_id=uid
        and p.status in ('approved','rejected') and p.review_notice_id is not null);
  end if;
  $b$),
    ('private.kitchen_notice_current(public.push_messages,uuid)', $b$if m.event='kitchen_application_reviewed' then
    return m.expires_at>statement_timestamp() and exists(
      select from private.kitchen_providers p
      where p.owner_id=recipient and p.status in ('approved','rejected')
        and m.idempotency_key='cook-review:'||p.review_notice_id);
  end if;
  $b$)
  ) as change(signature,added) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if length(src)-length(replace(src,step.added,''))<>length(step.added) then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,step.added,'');
  end loop;
end $undo$;

alter table private.kitchen_providers drop column if exists review_notice_id;
