-- Roll back with both services paused. Keep evidence and prior orders intact.

begin;

set local lock_timeout='4s';

-- Food retains its current menu rule. For shops the first stock check must
-- count due restocks just like shop_product_sellable, even before cron runs.
-- assert_service_ready still checks reviews, prescriptions and required choices.
do $stock$
declare step record; src text;
begin
  for step in select * from (values
    ('private.assert_partner_ready(public.restaurants)', $a$if venue.vertical_id in ('grocery','pharmacy') and venue.accepts_cash is not true then
    raise exception 'CASH_DISABLED' using errcode='23514';
  end if;
  if not exists(select from public.menu_items m where m.restaurant_id=venue.id and m.price_egp>0
    and case when venue.vertical_id in ('grocery','pharmacy') then public.item_in_stock(m) else m.is_available end) then$a$, $b$if not exists(select from public.menu_items m where m.restaurant_id=venue.id and m.is_available and m.price_egp>0) then$b$),
    ('private.service_checklist(public.restaurants)', $a$'service',venue.vertical_id,'accepts_cash',venue.accepts_cash,$a$, $b$'service',venue.vertical_id,$b$)
  ) as changes(signature,was,becomes) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if length(src)-length(replace(src,step.was,''))<>length(step.was) then
      raise exception 'Unexpected definition: %',step.signature;
    end if;
    execute replace(src,step.was,step.becomes);
  end loop;
end $stock$;

drop trigger require_cash_while_open on public.restaurants;
drop function private.require_cash_while_open();

-- Undo licence enforcement only. Preserve decisions, evidence, snapshots and
-- the closed state of affected shops. No shop is reopened by rollback.
drop trigger zz_check_pharmacy_order on public.orders;
drop trigger recheck_pharmacy_licence on public.kyc_documents;
drop function private.check_pharmacy_order(),private.recheck_pharmacy_licence(),private.pause_unlicensed_pharmacy(uuid,uuid);
drop function public.admin_sign_off_pharmacy(uuid,text,uuid);
alter function private.admin_sign_off_pharmacy(uuid,text) set schema public;
revoke all on function public.admin_sign_off_pharmacy(uuid,text) from public,anon;
grant execute on function public.admin_sign_off_pharmacy(uuid,text) to authenticated;
create or replace function private.pharmacy_signed_off(p_restaurant_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from private.shop_signoffs s where s.restaurant_id=p_restaurant_id and s.withdrawn_at is null
    and s.licence_document_id=private.latest_licence(p_restaurant_id))
$$;
revoke all on function private.pharmacy_signed_off(uuid) from public,anon,authenticated;

do $launch$
declare
  src text:=pg_get_functiondef('public.admin_launch_checklist(uuid)'::regprocedure);
  marker text:=' || private.shop_launch_details(venue,reach,riders,todo)';
begin
  if length(src)-length(replace(src,marker,''))<>length(marker) then
    raise exception 'Unexpected admin_launch_checklist definition';
  end if;
  execute replace(src,marker,'');
end $launch$;
drop function private.shop_launch_details(public.restaurants,integer,jsonb,text[]);

notify pgrst,'reload schema';

commit;
