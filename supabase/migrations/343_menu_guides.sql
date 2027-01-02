-- An editorial menu is a separate snapshot. Publishing it never grants a
-- merchant login, makes a dish sellable or changes a restaurant's status.
set local lock_timeout = '4s';

create table private.menu_guides (
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  slug text not null check (btrim(slug)<>''),
  name text not null check (btrim(name)<>''),
  zone text not null check (btrim(zone)<>''),
  cuisines text[] not null default '{}',
  cuisine_label text not null default '',
  logo text,
  cover_image text,
  published_at timestamptz
);
create table private.menu_guide_items (
  restaurant_id uuid not null references private.menu_guides(restaurant_id) on delete cascade,
  id uuid not null,
  section_id uuid not null,
  section text not null check (btrim(section)<>''),
  section_order integer not null,
  sort_order integer not null,
  name text not null check (btrim(name)<>''),
  price_egp integer not null check (price_egp>0),
  image text,
  primary key (restaurant_id,id)
);
alter table private.menu_guides enable row level security;
alter table private.menu_guide_items enable row level security;
revoke all on private.menu_guides,private.menu_guide_items from public,anon,authenticated,service_role;

-- A later closure, restoration or rename back must not revive a guide.
-- Keep the snapshot for review. Only a deliberate operator write can
-- republish it. Both removal and purchasing use separate registries.
create function private.retire_menu_guide() returns trigger
language plpgsql security definer set search_path='' as $$
declare venue uuid;
begin
  if tg_table_name='restaurants' then
    venue:=old.id;
  elsif tg_table_name='removed_partners' then
    venue:=case when tg_op='DELETE' then old.record_id else new.record_id end;
  else
    venue:=case when tg_op='DELETE' then old.restaurant_id else new.restaurant_id end;
  end if;
  update private.menu_guides set published_at=null
    where restaurant_id=venue and published_at is not null;
  return null;
end $$;
revoke all on function private.retire_menu_guide() from public,anon,authenticated,service_role;
create trigger retire_menu_guide after update on public.restaurants
  for each row when (
    (old.slug,old.name,old.zone,old.vertical_id,old.merchant_type,old.is_active,old.is_open)
      is distinct from
    (new.slug,new.name,new.zone,new.vertical_id,new.merchant_type,new.is_active,new.is_open)
    or ('rejected' in (new.onboarding_status,old.onboarding_status)
        and old.onboarding_status is distinct from new.onboarding_status)
  ) execute function private.retire_menu_guide();
create trigger retire_menu_guide after insert or update of kind,record_id on private.removed_partners
  for each row when (new.kind='restaurant') execute function private.retire_menu_guide();
-- Also clear a stale publication timestamp if the removal or registration
-- predated an operator import. Restoration must never publish material.
create trigger retire_menu_guide_on_restore after delete on private.removed_partners
  for each row when (old.kind='restaurant') execute function private.retire_menu_guide();
create trigger retire_menu_guide after insert or delete or update of restaurant_id on private.purchase_branches
  for each row execute function private.retire_menu_guide();

-- Only editorial values are returned, even if the restaurant's application
-- changes. A different display name is permitted for spelling corrections.
create function public.list_menu_guides()
returns table(id uuid,slug text,name text,zone text,cuisines text[],cuisine_label text,logo text,cover_image text)
language sql stable security definer set search_path='' as $$
  select g.restaurant_id,g.slug,g.name,g.zone,g.cuisines,g.cuisine_label,g.logo,g.cover_image
  from private.menu_guides g join public.restaurants r on r.id=g.restaurant_id
    and r.slug=g.slug and r.zone::text=g.zone
  where g.published_at<=statement_timestamp()
    and r.is_active is false and r.is_open is false
    and r.merchant_type='third_party' and r.vertical_id='food'
    and r.onboarding_status<>'rejected' and public.can_view_vertical(r.vertical_id)
    and not private.is_removed('restaurant',r.id)
    and not exists(select from private.purchase_branches b where b.restaurant_id=r.id)
    and exists(select from private.menu_guide_items i where i.restaurant_id=g.restaurant_id)
  order by g.name,g.restaurant_id
$$;

-- Reuse the listing decision even when a client already knows an ID.
create function public.menu_guide_items(p_restaurant_id uuid)
returns table(id uuid,restaurant_id uuid,section_id uuid,section text,name text,price_egp integer,image text)
language sql stable security definer set search_path='' as $$
  select i.id,i.restaurant_id,i.section_id,i.section,i.name,i.price_egp,i.image
  from private.menu_guide_items i
  where i.restaurant_id=p_restaurant_id
    and exists(select from public.list_menu_guides() g where g.id=p_restaurant_id)
  order by i.section_order,i.sort_order,i.id
$$;
revoke all on function public.list_menu_guides(),public.menu_guide_items(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.list_menu_guides(),public.menu_guide_items(uuid)
  to anon,authenticated;
notify pgrst,'reload schema';
