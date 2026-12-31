-- Takes away what 334_partner_autopilot.sql added. Restaurants and drivers that
-- joined stay as they are, and so do their logins and links. A driver whose
-- papers were never checked can't take jobs any more. Take the Partners page, the
-- Join page and the partner-join function back to the version before it first.
-- To stop only one part, use the switches on the Partners page instead.
begin;
select cron.unschedule('sharmeats-open-ready-restaurants');
do $undo$
declare step record; src text;
begin
  if exists(select from private.kitchen_service_reviews where health_valid_until is null) then
    raise exception 'A cook or chef was approved without a certificate. Pause or approve them again first.';
  end if;
  for step in select * from (values
    ('private.driver_can_work(uuid)','private.driver_papers_ok(d.id)',$a$private.partner_documents_ready(d.id,'driver')$a$),
    ('public.admin_set_driver_state(uuid,boolean,boolean)','private.driver_papers_ok(p_driver_id)',$a$private.partner_documents_ready(p_driver_id,'driver')$a$),
    ('private.guard_partner_publication()','if not private.opening_by_itself(new.id) then perform public.require_partner_admin(); end if;','perform public.require_partner_admin();'),
    ('public.kitchen_admin_approve_service(uuid,text,jsonb)',$b$(case when private.partner_switch('cook_papers_first') or p_checks ? 'health_valid_until'
       then '{"identity":true,"health_certificate":true,"payment":true,"terms":true}' else '{"payment":true,"terms":true}' end)::jsonb$b$,
      $a$'{"identity":true,"health_certificate":true,"payment":true,"terms":true}'$a$),
    ('public.kitchen_admin_approve_service(uuid,text,jsonb)',$b$  if (private.partner_switch('cook_papers_first') or p_checks ? 'health_valid_until') and (valid_until is null or not isfinite(valid_until)
     or valid_until <= (statement_timestamp() at time zone 'Africa/Cairo')::date) then$b$,
      $a$  if valid_until is null or not isfinite(valid_until)
     or valid_until <= (statement_timestamp() at time zone 'Africa/Cairo')::date then$a$),
    ('private.kitchen_service_live(uuid,text)',$b$      and case when r.health_valid_until is null then not private.partner_switch('cook_papers_first')
        else r.health_valid_until >= (statement_timestamp() at time zone 'Africa/Cairo')::date end)$b$,
      $a$      and r.health_valid_until >= (statement_timestamp() at time zone 'Africa/Cairo')::date)$a$)
  ) as change(signature,added,was) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if strpos(src,step.added)=0 then raise exception 'Unexpected body: %',step.signature; end if;
    execute replace(src,step.added,step.was);
  end loop;
end $undo$;
alter table private.kitchen_service_reviews alter column health_valid_until set not null;
drop trigger note_new_listing on public.restaurants;
drop trigger note_new_listing on private.on_the_spot_onboardings;
drop trigger stop_self_opening on public.restaurants;
drop function public.admin_partner_board(), public.partner_join_finish(uuid,uuid), public.partner_join_begin(uuid,text,jsonb), public.admin_hide_partner(uuid),
  private.open_ready_restaurants(), private.stop_self_opening(), private.note_new_listing(), private.opening_doubts(public.restaurants),
  private.opening_missing(public.restaurants), private.plain_name(text), private.opening_by_itself(uuid), private.driver_papers_ok(uuid),
  private.driver_paper_refused(uuid), public.admin_record_papers_seen(text,uuid,text), private.papers_seen_at(text,uuid), private.papers_about(text,uuid),
  public.admin_set_partner_switch(text,boolean), private.partner_switch(text);
drop table private.partner_joins, private.self_opening, private.papers_seen;
delete from public.platform_settings where key in ('partners_open_themselves','driver_papers_first','cook_papers_first');
commit;
notify pgrst,'reload schema';
