-- Takes away what 345_show_agreed_closed.sql added. A restaurant that is shown this
-- way is hidden first, because nothing checked its owner yet. Its owner keeps the
-- login, terms and payout given meanwhile. Put the admin dashboard back to the version
-- before it first. To stop only one restaurant, press Hide instead.
begin;
set local lock_timeout='4s';
update public.restaurants r set is_active=false,is_open=false,updated_at=now() from private.shown_closed s where s.restaurant_id=r.id;
do $undo$
declare item record; def text;
begin
  -- Last one first: the claim's new variable goes after the lines that use it.
  for item in select * from (select row_number() over () as n,c.* from (values
    -- The guard: one more way to become visible, and no way to open from there.
    ('private.guard_partner_publication()',$a$  elsif not old.is_active then$a$,
      $b$  elsif not old.is_active and private.showing_closed(new.id) then
    perform public.require_partner_admin();
    if new.is_open then raise exception 'PUBLISH_CLOSED' using errcode='23514'; end if;
  elsif old.is_active and new.is_open and private.is_shown_closed(new.id) then
    raise exception 'APPROVAL_REQUIRED' using errcode='23514';
  elsif not old.is_active then$b$),
    -- An admin gives the owner a login.
    ('public.admin_onboard_restaurant_on_the_spot(uuid,text,text,uuid,text,text,text,double precision,double precision,text,text,text,text,text,text)',
      $a$       and not is_active and onboarding_status in ('draft', 'live')$a$,
      $b$       and (not is_active or private.is_shown_closed(id)) and onboarding_status in ('draft', 'live')$b$),
    -- The owner accepts the terms, adds the payout and corrects the pin.
    ('public.accept_partner_terms(uuid,text)',$a$ and not is_active and onboarding_status$a$,
      $b$ and (not is_active or private.is_shown_closed(id)) and onboarding_status$b$),
    ('public.submit_partner_payout(uuid,text,text,text,text)',$a$ or venue.is_active or $a$,
      $b$ or (venue.is_active and not private.is_shown_closed(venue.id)) or $b$),
    ('private.guard_partner_payout()',$a$  if old.is_active or old.onboarding_status$a$,
      $b$  if (old.is_active and not private.is_shown_closed(old.id)) or old.onboarding_status$b$),
    ('public.set_restaurant_location(uuid,double precision,double precision)',$a$  if venue.is_active and coalesce($a$,
      $b$  if venue.is_active and not private.is_shown_closed(venue.id) and coalesce($b$),
    -- The owner asks to manage it from the dashboard's sign-up.
    ('public.admin_verify_claim_authority(uuid,text)',$a$ and not is_active and vertical_id='food'$a$,
      $b$ and (not is_active or private.is_shown_closed(id)) and vertical_id='food'$b$),
    ('public.submit_claim_evidence(uuid,text,text,text,text,text,text)',$a$ and not is_active for update;$a$,
      $b$ and (not is_active or private.is_shown_closed(id)) for update;$b$),
    ('public.admin_decide_restaurant_claim(uuid,boolean,text)',$a$closed_count int:=0;$a$,$b$closed_count int:=0; shown boolean;$b$),
    ('public.admin_decide_restaurant_claim(uuid,boolean,text)',$a$  if venue.is_active or venue.vertical_id<>'food'$a$,
      $b$  shown:=private.take_back_shown(venue.id);
  if (venue.is_active and not shown) or venue.vertical_id<>'food'$b$),
    ('public.admin_decide_restaurant_claim(uuid,boolean,text)',$a$  perform private.assert_partner_ready(venue);$a$,
      $b$  perform private.assert_partner_ready(venue);
  if shown then update public.restaurants set is_active=true,is_open=false where id=venue.id; end if;$b$),
    -- The Onboarding page's Approve and Reject.
    ('public.approve_restaurant(uuid,text,text)',$a$  select * into venue from public.restaurants where id=p_restaurant_id and onboarding_status$a$,
      $b$  perform private.take_back_shown(r.id) from public.restaurants r where r.id=p_restaurant_id and r.onboarding_status in ('submitted','rejected');
  select * into venue from public.restaurants where id=p_restaurant_id and onboarding_status$b$)
  ) c(fn,was,becomes)) d order by n desc loop
    def:=pg_get_functiondef(item.fn::regprocedure);
    if length(def)-length(replace(def,item.becomes,''))<>length(item.becomes) then raise exception 'Unexpected body: %',item.fn; end if;
    execute replace(def,item.becomes,item.was);
  end loop;
end $undo$;
drop trigger forget_shown_closed on public.restaurants;
drop function public.admin_show_restaurant_closed(uuid,integer,text),public.admin_shown_closed_state(uuid),private.show_closed_blockers(public.restaurants),
  private.take_back_shown(uuid),private.forget_shown_closed(),private.showing_closed(uuid),private.is_shown_closed(uuid);
drop table private.shown_closed;
commit;
notify pgrst,'reload schema';
