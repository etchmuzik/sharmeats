-- Show an agreed restaurant as closed before its owner has signed up.
--
-- We prepare a restaurant we agreed with, an admin shows it to customers, and the
-- owner finishes meanwhile: login, terms, payout. It can't open for orders until an
-- admin approves it, and that approval runs every check it runs today.
--
-- 1. admin_show_restaurant_closed is the only way in. It takes one restaurant, with
--    the number of dishes the admin saw and a note on what was agreed. The listings
--    imported in June with a made-up menu are refused, so are tests and branches.
-- 2. private.shown_closed holds the restaurants shown this way. While one is listed
--    it can't open. Hiding it by any route takes it off the list.
-- 3. The steps an owner takes before approval ask for a hidden restaurant. They now
--    take one from this list too. Everyone else's rules stay as they were.
-- 4. Approving hides it and shows it again in the same transaction, so the guard of
--    295 checks login, terms, payout, menu and pin as for any other restaurant.
-- Nothing is shown by applying this. Undo: scripts/rollback-345-show-agreed-closed.sql.
set local lock_timeout='3s';

create table private.shown_closed(
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  note text not null check (char_length(note) between 6 and 160),
  shown_by uuid not null,
  shown_at timestamptz not null default clock_timestamp(),
  showing_tx bigint -- the transaction that shows it, and no other
);
alter table private.shown_closed enable row level security;
revoke all on private.shown_closed from public,anon,authenticated,service_role;

create function private.is_shown_closed(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from private.shown_closed where restaurant_id=p_id)
$$;
create function private.showing_closed(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from private.shown_closed where restaurant_id=p_id and showing_tx=txid_current())
$$;

-- Why this restaurant can't be shown this way, in the order an admin should read it.
create function private.show_closed_blockers(v public.restaurants) returns text[]
language sql stable security definer set search_path = '' as $$
  select array_remove(array[
    case when v.vertical_id<>'food' or v.merchant_type<>'third_party'
      or exists(select from private.purchase_branches b where b.restaurant_id=v.id) then 'NOT_A_PARTNER_RESTAURANT' end,
    case when private.is_removed('restaurant',v.id) then 'RESTAURANT_REMOVED' end,
    case when v.is_active then 'ALREADY_VISIBLE' end,
    case when v.onboarding_status='rejected' then 'APPLICATION_REJECTED' end,
    -- Its owner already finished: the ordinary switch shows it.
    case when v.onboarding_status='approved' then 'ALREADY_APPROVED' end,
    case when exists(select from private.self_opening s where s.restaurant_id=v.id and s.stopped_at is null) then 'OPENS_BY_ITSELF' end,
    case when exists(select from private.sample_shops s where s.restaurant_id=v.id)
      or 'test_words'=any(private.opening_doubts(v)) then 'TEST_LISTING' end,
    case when v.geo is null then 'LOCATION_REQUIRED' end,
    case when not exists(select from public.menu_items m where m.restaurant_id=v.id and m.is_available and m.price_egp>0) then 'MENU_EMPTY' end,
    -- The June import wrote a made-up menu for every listing, on one day. A real menu
    -- was typed or read later, with those dishes switched off.
    case when exists(select from public.menu_items m where m.restaurant_id=v.id and m.is_available
      and m.created_at<timestamptz '2026-07-01 00:00+03') then 'MENU_GENERATED' end],null)
$$;

-- What the admin reads before pressing, and what is true afterwards.
create function public.admin_shown_closed_state(p_restaurant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v public.restaurants; s private.shown_closed;
begin
  perform public.require_partner_admin();
  select * into v from public.restaurants where id=p_restaurant_id;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  select * into s from private.shown_closed where restaurant_id=v.id;
  return jsonb_build_object('shown',s.restaurant_id is not null,'note',s.note,'shown_at',s.shown_at,
    'blockers',to_jsonb(case when s.restaurant_id is null then private.show_closed_blockers(v) else '{}'::text[] end),
    'missing',to_jsonb(array(select m from unnest(private.opening_missing(v)) m where m<>'dishes')),
    'dishes',(select count(*) from public.menu_items m where m.restaurant_id=v.id and m.is_available and m.price_egp>0),
    'without_photo',(select count(*) from public.menu_items m where m.restaurant_id=v.id and m.is_available and m.price_egp>0 and nullif(btrim(m.image),'') is null),
    'examples',(select coalesce(jsonb_agg(jsonb_build_object('name',x.name,'price_egp',x.price_egp)),'[]') from (
      select m.name,m.price_egp from public.menu_items m where m.restaurant_id=v.id and m.is_available and m.price_egp>0 order by m.name,m.id limit 5) x));
end $$;

create function public.admin_show_restaurant_closed(p_restaurant_id uuid,p_dishes integer,p_note text) returns void
language plpgsql security definer set search_path = '' as $$
declare v public.restaurants; why text[]; n integer;
begin
  perform public.require_partner_admin();
  select * into v from public.restaurants where id=p_restaurant_id for update;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  why:=private.show_closed_blockers(v);
  if why<>'{}' then raise exception '%',why[1] using errcode='23514'; end if;
  if p_note is null or char_length(btrim(p_note)) not between 6 and 160 then raise exception 'NOTE_REQUIRED' using errcode='23514'; end if;
  -- The admin looked at this menu, not at one that changed since.
  select count(*) into n from public.menu_items m where m.restaurant_id=v.id and m.is_available and m.price_egp>0;
  if p_dishes is distinct from n then raise exception 'MENU_CHANGED' using errcode='23514'; end if;
  insert into private.shown_closed(restaurant_id,note,shown_by,showing_tx) values(v.id,btrim(p_note),auth.uid(),txid_current());
  update public.restaurants set is_active=true,is_open=false,updated_at=now() where id=v.id;
  update private.shown_closed set showing_tx=null where restaurant_id=v.id;
  perform private.log_admin_change('edited','restaurant',v.id,array['shown_closed']);
end $$;

-- Hidden by any route: it starts again from the beginning.
create function private.forget_shown_closed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.shown_closed where restaurant_id=new.id;
  return null;
end $$;
create trigger forget_shown_closed after update of is_active on public.restaurants
for each row when (old.is_active and not new.is_active) execute function private.forget_shown_closed();

-- Takes it back to hidden, so that what follows is the ordinary approval. Says whether it did.
create function private.take_back_shown(p_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_shown_closed(p_id) then return false; end if;
  update public.restaurants set is_active=false,is_open=false,updated_at=now() where id=p_id;
  return true;
end $$;

do $patch$
declare item record; def text;
begin
  for item in select * from (values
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
  ) c(fn,was,becomes) loop
    def:=pg_get_functiondef(item.fn::regprocedure);
    if length(def)-length(replace(def,item.was,''))<>length(item.was) then raise exception 'Unexpected body: %',item.fn; end if;
    execute replace(def,item.was,item.becomes);
  end loop;
end $patch$;

revoke all on function private.is_shown_closed(uuid),private.showing_closed(uuid),private.show_closed_blockers(public.restaurants),
  private.forget_shown_closed(),private.take_back_shown(uuid) from public,anon,authenticated,service_role;
revoke all on function public.admin_shown_closed_state(uuid),public.admin_show_restaurant_closed(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.admin_shown_closed_state(uuid),public.admin_show_restaurant_closed(uuid,integer,text) to authenticated;
notify pgrst,'reload schema';
