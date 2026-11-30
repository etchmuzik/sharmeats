-- Dishes and add-ons use the same database clock. The physical boolean keeps
-- its legacy meaning; new reads and checkout also work when pg_cron is late.
alter table public.menu_items add column restock_at timestamptz,
 add constraint menu_items_restock_check check(restock_at is null or (not is_available and isfinite(restock_at)));
-- Effective stock includes physically unavailable rows; the old partial restaurant index cannot cover a menu refresh.
create index menu_items_restaurant_sort_idx on public.menu_items(restaurant_id,sort_order);
create index menu_items_restock_due_idx on public.menu_items(restock_at,restaurant_id,id) where restock_at is not null;

create function public.item_in_stock(public.menu_items) returns boolean
language sql stable security invoker set search_path='' as $$
 select $1.is_available or coalesce($1.restock_at<=statement_timestamp(),false)
$$;
revoke all on function public.item_in_stock(public.menu_items) from public;
grant execute on function public.item_in_stock(public.menu_items) to anon,authenticated,service_role;

-- Stock decisions are permitted to line cooks under migration 136. The
-- existing trigger continues protecting all identity, price and tenant fields.
create or replace function public.menu_items_staff_writable_columns() returns text[]
language sql immutable as $$select array['is_available','sort_order','restock_at']::text[]$$;

-- Existing menu APIs have table-level write privileges. Only the scoped
-- stock RPC may schedule/replace a deadline on behalf of a signed client.
-- Legacy direct boolean writes remain subject to the ordinary RLS rules.
create function private.require_dish_stock_rpc() returns trigger language plpgsql set search_path='' as $$
begin
 if current_user in ('anon','authenticated') and
    ((tg_op='INSERT' and new.restock_at is not null) or
     (tg_op='UPDATE' and new.restock_at is distinct from old.restock_at)) then
   raise exception 'USE_STOCK_CONTROL' using errcode='42501'; end if;
 return new;
end $$;
revoke all on function private.require_dish_stock_rpc() from public,anon,authenticated;
create trigger dish_stock_deadline_authority before insert or update of restock_at on public.menu_items
 for each row execute function private.require_dish_stock_rpc();

-- Released kitchen clients PATCH only is_available. Reopening early or
-- explicitly keeping the same item sold out must clear the pending timer.
-- A full-form save of unrelated catalog fields keeps an unchanged timer.
create function private.clear_manual_item_restock() returns trigger language plpgsql set search_path='' as $$
begin
 if new.restock_at is not null and new.restock_at is not distinct from old.restock_at and
   (new.is_available or (to_jsonb(new)-'is_available')=(to_jsonb(old)-'is_available')) then
   new.restock_at:=null;
 end if;
 return new;
end $$;
revoke all on function private.clear_manual_item_restock() from public,anon,authenticated;
create trigger item_stock_manual_override before update of is_available on public.menu_items
 for each row execute function private.clear_manual_item_restock();

create function private.menu_stock_deadline(available boolean,at_time timestamptz,minutes integer) returns timestamptz
language plpgsql volatile set search_path='' as $$
declare started timestamptz:=clock_timestamp();
begin
 if available is null or (at_time is not null and (minutes is not null or available or not isfinite(at_time) or at_time<=started))
   or (minutes is not null and (available or minutes not between 1 and 10080)) then
   raise exception 'INVALID_RESTOCK_TIME' using errcode='23514'; end if;
 return coalesce(at_time,started+make_interval(mins=>minutes));
end $$;
revoke all on function private.menu_stock_deadline(boolean,timestamptz,integer) from public,anon,authenticated;

create function public.merchant_set_menu_item_available(p_item_id uuid,p_available boolean,p_restock_at timestamptz default null,p_duration_minutes integer default null)
returns void language plpgsql security definer set search_path='' as $$
declare venue uuid; item public.menu_items; deadline timestamptz;
begin
 -- Use the venue then the item lock order of checkout and menu imports. Only
 -- a caller on this venue can take its lock; membership is held to commit.
 select r.id into venue from public.restaurants r join public.menu_items i on i.restaurant_id=r.id
  join public.merchant_staff m on m.restaurant_id=r.id and m.profile_id=auth.uid()
  join public.users u on u.id=m.profile_id and not u.is_blocked
  where i.id=p_item_id for update of r for share of m,u;
 if not found then raise exception 'ITEM_UNAVAILABLE_TO_STAFF' using errcode='42501'; end if;
 select * into item from public.menu_items where id=p_item_id and restaurant_id=venue for update;
 if not found then raise exception 'ITEM_UNAVAILABLE_TO_STAFF' using errcode='42501'; end if;
 deadline:=private.menu_stock_deadline(p_available,p_restock_at,p_duration_minutes);
 if item.is_available is not distinct from p_available and item.restock_at is not distinct from deadline then return; end if;
 update public.menu_items set is_available=p_available,restock_at=deadline where id=p_item_id;
end $$;
revoke all on function public.merchant_set_menu_item_available(uuid,boolean,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.merchant_set_menu_item_available(uuid,boolean,timestamptz,integer) to authenticated;

-- Preserve the two- and three-argument add-on API. Both kinds of stock
-- presets now use database time measured after waiting for concurrent edits.
drop function public.merchant_set_modifier_option_available(uuid,boolean,timestamptz);
create function public.merchant_set_modifier_option_available(p_option_id uuid,p_available boolean,p_restock_at timestamptz default null,p_duration_minutes integer default null)
returns void language plpgsql security definer set search_path='' as $$
declare venue uuid; opt public.modifier_options; deadline timestamptz;
begin
 select r.id into venue from public.restaurants r join public.menu_items i on i.restaurant_id=r.id
  join public.modifiers g on g.item_id=i.id join public.modifier_options o on o.modifier_id=g.id
  join public.merchant_staff m on m.restaurant_id=r.id and m.profile_id=auth.uid()
  join public.users u on u.id=m.profile_id and not u.is_blocked where o.id=p_option_id for update of r for share of m,u;
 if not found then raise exception 'OPTION_UNAVAILABLE_TO_STAFF' using errcode='42501'; end if;
 select o.* into opt from public.modifier_options o join public.modifiers g on g.id=o.modifier_id
  join public.menu_items i on i.id=g.item_id where o.id=p_option_id and i.restaurant_id=venue for update of o for share of i,g;
 if not found then raise exception 'OPTION_UNAVAILABLE_TO_STAFF' using errcode='42501'; end if;
 deadline:=private.menu_stock_deadline(p_available,p_restock_at,p_duration_minutes);
 update public.modifier_options set is_available=p_available,restock_at=deadline where id=p_option_id and
   (is_available is distinct from p_available or restock_at is distinct from deadline);
end $$;
revoke all on function public.merchant_set_modifier_option_available(uuid,boolean,timestamptz,integer) from public,anon,authenticated;
grant execute on function public.merchant_set_modifier_option_available(uuid,boolean,timestamptz,integer) to authenticated;

-- The sweep serves old physical-boolean clients, writes normal availability
-- history, and naturally republishes menu changes. A busy venue or item is
-- retried on the next minute. Clamp the amount of work held in one transaction.
create function private.restore_due_menu_item_stock() returns void language plpgsql
set search_path='' as $$
declare venue uuid; remaining int:=250; moved int;
 previous_source text:=current_setting('sharmeats.availability_source',true);
 previous_key text:=current_setting('sharmeats.availability_idem',true);
begin
 -- Set the audit context within the worker transaction. Managed migration roles
 -- cannot install arbitrary settings as function-level configuration.
 perform set_config('sharmeats.availability_source','system',true),set_config('sharmeats.availability_idem','',true);
 for venue in select r.id from public.restaurants r where exists(select from public.menu_items i
    where i.restaurant_id=r.id and i.restock_at<=statement_timestamp()) order by r.id limit 100 for update skip locked loop
   with due as materialized (select id from public.menu_items where restaurant_id=venue and restock_at<=statement_timestamp()
     order by restock_at,id limit remaining for update skip locked)
   update public.menu_items i set is_available=true,restock_at=null from due
     where i.id=due.id and i.restock_at<=statement_timestamp();
   get diagnostics moved=row_count;
   remaining:=remaining-moved;
   exit when remaining=0;
 end loop;
 perform set_config('sharmeats.availability_source',coalesce(previous_source,''),true),
   set_config('sharmeats.availability_idem',coalesce(previous_key,''),true);
end $$;
revoke all on function private.restore_due_menu_item_stock() from public,anon,authenticated;
select cron.schedule('sharmeats-restore-dish-stock','* * * * *','select private.restore_due_menu_item_stock()');

-- Keep the active-venue, vertical, staff and admin predicates of 153, changing
-- only the stock decision. Nested reads on modifiers inherit this item policy.
alter policy menu_items_read on public.menu_items using (
 (public.item_in_stock(menu_items) and exists (select from public.restaurants r
   where r.id=menu_items.restaurant_id and r.is_active and public.can_view_vertical(r.vertical_id)))
 or public.is_merchant_staff(restaurant_id) or ((select public.auth_role())='admin'::public.app_role));

create or replace function private.item_replacement_snapshot(o public.orders,line jsonb,replacement uuid)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare candidate public.menu_items;
begin
 if replacement is null then return null; end if;
 select * into candidate from public.menu_items i where i.id=replacement and i.restaurant_id=o.restaurant_id and public.item_in_stock(i) for update;
 if not found or candidate.id::text=line->>'itemId' then raise exception 'REPLACEMENT_UNAVAILABLE' using errcode='23514'; end if;
 return jsonb_build_object('itemId',candidate.id,'name',candidate.name,'quantity',(line->>'quantity')::int,
  'basePriceEgp',candidate.price_egp,'lineTotalEgp',candidate.price_egp*(line->>'quantity')::int,
  'modifierChoices','[]'::jsonb,'notes',line->'notes','sku',candidate.sku,'barcode',candidate.barcode,
  'unit',candidate.unit,'requiresPrescription',candidate.requires_prescription,
  'flags',to_jsonb(candidate.flags),'description',candidate.description);
end $$;
revoke all on function private.item_replacement_snapshot(public.orders,jsonb,uuid) from public,anon,authenticated;

-- Preserve all access checks, money, snapshots and receipt replay in their
-- effective definitions. Every expected stock predicate must be present.
do $patch$
declare patch record; def text;
begin
 for patch in select * from (values
  ('public.prepare_cart(uuid,jsonb)', 'if not v_item.is_available then', 'if not public.item_in_stock(v_item) then'),
  ('public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[],integer)',
   'and i.is_available for update','and public.item_in_stock(i) for update'),
  ('private.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[])',
   'if not v_item.is_available then','if not public.item_in_stock(v_item) then'),
  ('private.assert_order_modifier_invariants(uuid,jsonb)','and mi.is_available','and public.item_in_stock(mi)'),
  ('public.search_catalog(text,text,uuid,integer,text,uuid)','m.price_egp, m.is_available','m.price_egp, public.item_in_stock(m)'),
  ('public.my_favorite_items()','m.image, m.is_available','m.image, public.item_in_stock(m)')
 ) definitions(signature,needle,replacement) loop
   def:=pg_get_functiondef(patch.signature::regprocedure);
   if strpos(def,patch.needle)=0 then raise exception 'Unexpected stock authority in %',patch.signature; end if;
   execute replace(def,patch.needle,patch.replacement);
 end loop;
end $patch$;
notify pgrst,'reload schema';
