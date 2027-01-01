-- Apply atomically after 333-336. Does not enable any service or sign-up switch.

set local lock_timeout='4s';

-- Food retains its current menu rule. For shops the first stock check must
-- count due restocks just like shop_product_sellable, even before cron runs.
-- assert_service_ready still checks reviews, prescriptions and required choices.
do $stock$
declare step record; src text;
begin
  for step in select * from (values
    ('private.assert_partner_ready(public.restaurants)', $a$if not exists(select from public.menu_items m where m.restaurant_id=venue.id and m.is_available and m.price_egp>0) then$a$, $b$if venue.vertical_id in ('grocery','pharmacy') and venue.accepts_cash is not true then
    raise exception 'CASH_DISABLED' using errcode='23514';
  end if;
  if not exists(select from public.menu_items m where m.restaurant_id=venue.id and m.price_egp>0
    and case when venue.vertical_id in ('grocery','pharmacy') then public.item_in_stock(m) else m.is_available end) then$b$),
    ('private.service_checklist(public.restaurants)', $a$'service',venue.vertical_id,$a$, $b$'service',venue.vertical_id,'accepts_cash',venue.accepts_cash,$b$)
  ) as changes(signature,was,becomes) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if length(src)-length(replace(src,step.was,''))<>length(step.was) then
      raise exception 'Unexpected definition: %',step.signature;
    end if;
    execute replace(src,step.was,step.becomes);
  end loop;
end $stock$;

-- Reject changing an open shop to a payment mode the server cannot take.
-- A closed shop can edit its settings, but opening it runs the check above.
create function private.require_cash_while_open() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'CASH_DISABLED' using errcode='23514';
end $$;
revoke all on function private.require_cash_while_open() from public,anon,authenticated;
create trigger require_cash_while_open before update of accepts_cash on public.restaurants
for each row when (new.vertical_id in ('grocery','pharmacy') and new.is_open and new.accepts_cash is not true)
execute function private.require_cash_while_open();

-- Pause any existing open shop that can take no payment. Keep its approval,
-- orders and stock intact. Restoring cash must not automatically reopen it.
do $cash$
declare ids uuid[];
begin
  select array_agg(id) into ids from (select id from public.restaurants
    where vertical_id in ('grocery','pharmacy') and is_open and accepts_cash is not true
    order by id for update) shops;
  if ids is not null then
    perform private.snapshot_shops(ids,'Cash disabled before 337');
    update public.restaurants set is_open=false where id=any(ids);
  end if;
end $cash$;

-- A licence is valid only while the latest evidence is still approved, its
-- object exists and that specific document has a current owner sign-off.
create or replace function private.pharmacy_signed_off(p_restaurant_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from private.shop_signoffs s where s.restaurant_id=p_restaurant_id and s.withdrawn_at is null
    and s.licence_document_id=private.latest_licence(p_restaurant_id))
    and private.service_papers_missing(p_restaurant_id,array['pharmacy_license'])='{}'::text[]
$$;
revoke all on function private.pharmacy_signed_off(uuid) from public,anon,authenticated;

-- Keep 333's MFA, owner, full document and audit checks intact. Only the
-- versioned signature is exposed. A stale dashboard must refresh the licence.
alter function public.admin_sign_off_pharmacy(uuid,text) set schema private;
revoke all on function private.admin_sign_off_pharmacy(uuid,text) from public,anon,authenticated;
create function public.admin_sign_off_pharmacy(p_restaurant_id uuid,p_reference text,p_licence_document_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  if public.is_platform_owner(auth.uid()) is not true then raise exception 'OWNER_REQUIRED' using errcode='23514'; end if;
  perform from public.restaurants where id=p_restaurant_id and vertical_id='pharmacy' for update;
  if not found or exists(select from private.sample_shops where restaurant_id=p_restaurant_id) then
    raise exception 'PHARMACY_REQUIRED' using errcode='23514';
  end if;
  if p_licence_document_id is null or p_licence_document_id is distinct from private.latest_licence(p_restaurant_id) then
    raise exception 'LICENCE_CHANGED' using errcode='23514';
  end if;
  perform private.admin_sign_off_pharmacy(p_restaurant_id,p_reference);
end $$;
revoke all on function public.admin_sign_off_pharmacy(uuid,text,uuid) from public,anon;
grant execute on function public.admin_sign_off_pharmacy(uuid,text,uuid) to authenticated;

-- Take the same merchant row lock as sign-off, publication and checkout. Retire
-- the old decision even on a closed shop, so restoring a rejected photo cannot
-- silently reactivate it. Orders already placed are left alone.
create function private.pause_unlicensed_pharmacy(p_shop uuid,p_replaced uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform from public.restaurants where id=p_shop and vertical_id='pharmacy' for update;
  if not found or exists(select from private.sample_shops where restaurant_id=p_shop) then return; end if;
  if private.pharmacy_signed_off(p_shop) is true and not exists(
    select from private.shop_signoffs where restaurant_id=p_shop and withdrawn_at is null and licence_document_id=p_replaced
  ) then return; end if;
  update private.shop_signoffs set withdrawn_at=clock_timestamp(),withdrawn_by=auth.uid(),
    withdrawn_reason='Pharmacy licence replaced or no longer approved'
    where restaurant_id=p_shop and withdrawn_at is null;
  update public.restaurants set is_active=false,is_open=false,
    onboarding_status=case when onboarding_status in ('approved','live') then 'submitted' else onboarding_status end
    where id=p_shop and (is_active or is_open or onboarding_status='approved');
end $$;
revoke all on function private.pause_unlicensed_pharmacy(uuid,uuid) from public,anon,authenticated;

create function private.recheck_pharmacy_licence() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op<>'INSERT' and old.subject_type='restaurant' and old.doc_type='pharmacy_license' then
    -- A corrected file or reassigned record can retain its database ID.
    perform private.pause_unlicensed_pharmacy(old.subject_id,
      case when tg_op='DELETE' or (old.id,old.storage_path,old.subject_type,old.subject_id,old.doc_type)
        is distinct from (new.id,new.storage_path,new.subject_type,new.subject_id,new.doc_type) then old.id end);
  end if;
  if tg_op<>'DELETE' and new.subject_type='restaurant' and new.doc_type='pharmacy_license'
     and (tg_op='INSERT' or (old.subject_type,old.subject_id,old.doc_type)
        is distinct from (new.subject_type,new.subject_id,new.doc_type)) then
    perform private.pause_unlicensed_pharmacy(new.subject_id,null);
  end if;
  return null;
end $$;
revoke all on function private.recheck_pharmacy_licence() from public,anon,authenticated;
create trigger recheck_pharmacy_licence after insert or update or delete on public.kyc_documents
for each row execute function private.recheck_pharmacy_licence();

-- The server stamps the merchant's real service in orders_stamp_vertical (157).
-- Recheck on INSERT only, including if an evidence file became unavailable
-- without a document update. Existing order retries and delivery updates remain possible.
create function private.check_pharmacy_order() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform from public.restaurants where id=new.restaurant_id and vertical_id='pharmacy'
    and is_active and is_open and onboarding_status='approved' for update;
  if not found or private.pharmacy_signed_off(new.restaurant_id) is not true then
    raise exception 'MERCHANT_CLOSED' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.check_pharmacy_order() from public,anon,authenticated;
create trigger zz_check_pharmacy_order before insert on public.orders
for each row when (new.vertical_id='pharmacy') execute function private.check_pharmacy_order();

-- Reconcile pre-existing lapses too. Preserve a record and never auto-reopen.
do $licences$
declare shop uuid;
begin
  for shop in select r.id from public.restaurants r where r.vertical_id='pharmacy'
      and not exists(select from private.sample_shops s where s.restaurant_id=r.id)
      and (r.is_active or r.is_open or r.onboarding_status='approved' or exists(
        select from private.shop_signoffs s where s.restaurant_id=r.id and s.withdrawn_at is null))
      and private.pharmacy_signed_off(r.id) is not true order by r.id for update of r
  loop
    perform private.snapshot_shops(array[shop],'Invalid pharmacy licence before 337');
    perform private.pause_unlicensed_pharmacy(shop,null);
  end loop;
end $licences$;

-- Keep the fleet totals from 333 for context. Readiness requires a match on
-- one rider in the same 20-candidate pickup pool as auto-dispatch (189).
-- nearest_drivers already checks shift, distance, fresh GPS, approval and
-- driver_slot_free (201, 296). Only aggregate counts leave this function.
create function private.shop_launch_details(venue public.restaurants,reach integer,riders jsonb,todo text[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  alerted integer;
  cash_room integer;
begin
  if venue.vertical_id is null or venue.vertical_id not in ('grocery','pharmacy') then return '{}'::jsonb; end if;

  -- Same installation checks as the phone alert test (285). Multiple phones
  -- on one driver still count once. Registration cannot prove actual delivery.
  with candidates as materialized (
    select d.id from public.nearest_drivers(venue.geo,reach,20) n
    join public.drivers d on d.id=n.driver_id
    where exists(select from public.push_tokens t
      where t.user_id=d.profile_id and t.app_surface='driver'
        and t.expo_project_id is not null and t.platform in ('ios','android')
        and t.token ~ '^(ExponentPushToken|ExpoPushToken)\[[^][[:space:]]+\]$')
  )
  -- With no order the outcome from 149 is always 'allowed'. Instead check
  -- whether ANY positive amount could pass the enforced limit right now.
  -- Actual assignment still calls driver_cod_capacity with the order's total.
  select count(*),count(*) filter (where
      cap.mode='observe' or (cap.mode='enforce' and (cap.held_egp < cap.hard_limit_egp
        or exists(select from public.driver_cod_overrides o where o.driver_id=c.id and o.expires_at>now()))))
    into alerted,cash_room
    from candidates c left join lateral public.driver_cod_capacity(c.id,null) cap on true;

  if (riders->>'near_and_free')::integer>0 and alerted=0 then
    todo:=todo||'RIDER_NEAR_ALERTS'::text;
  elsif alerted>0 and cash_room=0 then
    todo:=todo||'RIDER_CASH_LIMIT'::text;
  end if;
  if venue.accepts_cash is not true then todo:=todo||'CASH_DISABLED'::text; end if;

  return jsonb_build_object('riders',riders||jsonb_build_object('near_with_alerts',alerted,'near_with_cash_room',cash_room),
    'accepts_cash',venue.accepts_cash,'todo',to_jsonb(todo))
    || case when venue.vertical_id='pharmacy'
      then jsonb_build_object('licence_document_id',private.latest_licence(venue.id)) else '{}'::jsonb end;
end $$;
revoke all on function private.shop_launch_details(public.restaurants,integer,jsonb,text[]) from public,anon,authenticated;

-- Preserve the MFA check, the original grant list and all unrelated metrics.
do $launch$
declare
  src text:=pg_get_functiondef('public.admin_launch_checklist(uuid)'::regprocedure);
  marker text:=$m$'areas',areas,'dispatch',dispatch,'todo',to_jsonb(todo))$m$;
begin
  if length(src)-length(replace(src,marker,''))<>length(marker) or position('private.shop_launch_details(' in src)>0 then
    raise exception 'Unexpected admin_launch_checklist definition';
  end if;
  execute replace(src,marker,marker||' || private.shop_launch_details(venue,reach,riders,todo)');
end $launch$;

notify pgrst,'reload schema';
