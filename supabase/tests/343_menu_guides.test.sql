\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts=on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
create type public.zone_type as enum ('nabq','hadaba');
create type public.merchant_type as enum ('third_party','own_brand');
create table public.restaurants (
  id uuid primary key, slug text, name text, zone public.zone_type,
  vertical_id text default 'food', merchant_type public.merchant_type default 'third_party',
  onboarding_status text default 'draft', is_active boolean default false, is_open boolean default false,
  phone text default 'private contact', address text default 'private address'
);
alter table public.restaurants enable row level security;
grant select on public.restaurants to anon,authenticated;
create table private.removed_partners(kind text,record_id uuid,primary key(kind,record_id));
create table private.purchase_branches(restaurant_id uuid primary key);
create function private.is_removed(text,uuid) returns boolean language sql stable as $$
  select exists(select from private.removed_partners where kind=$1 and record_id=$2)
$$;
create function public.can_view_vertical(text) returns boolean language sql stable as $$
  select $1='food' and current_setting('test.food',true)='visible'
$$;
-- Exercise restrictive ACLs even in a project with broad default grants.
alter default privileges in schema private grant all on tables to anon,authenticated,service_role;
alter default privileges in schema public grant execute on functions to service_role;
\ir ../migrations/343_menu_guides.sql

set local test.food='visible';
do $$
declare who text; rel text;
begin
  assert not exists(select from private.menu_guides);
  assert not exists(select from private.menu_guide_items);
  foreach who in array array['anon','authenticated','service_role'] loop
    foreach rel in array array['private.menu_guides','private.menu_guide_items'] loop
      assert (select relrowsecurity from pg_class where oid=rel::regclass);
      assert not has_table_privilege(who,rel,'select,insert,update,delete,truncate,references,trigger');
    end loop;
    assert not has_function_privilege(who,'private.retire_menu_guide()','execute');
    assert has_function_privilege(who,'public.list_menu_guides()','execute')=(who<>'service_role');
    assert has_function_privilege(who,'public.menu_guide_items(uuid)','execute')=(who<>'service_role');
  end loop;
end $$;

-- Each fixture starts with a private listing. Deliberately do not create
-- menu_items or menu_sections. Reading a guide cannot require a live menu.
insert into public.restaurants(id,slug,name,zone)
  select ('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,
    'venue-'||n,'Application '||n,'nabq' from generate_series(1,13) n;
update public.restaurants set is_active=true where slug='venue-4';
update public.restaurants set is_open=true where slug='venue-5';
update public.restaurants set merchant_type='own_brand' where slug='venue-6';
update public.restaurants set vertical_id='grocery' where slug='venue-7';
update public.restaurants set onboarding_status='rejected' where slug='venue-8';
insert into private.removed_partners select 'restaurant',id from public.restaurants where slug='venue-9';
insert into private.purchase_branches select id from public.restaurants where slug='venue-10';
insert into private.menu_guides(restaurant_id,slug,name,zone,cuisines,cuisine_label,logo,cover_image,published_at)
  select id,case when slug='venue-11' then 'other' else slug end,'Editorial '||slug,
    case when slug='venue-12' then 'hadaba' else zone::text end,array['grill'],'Grill','logo','cover',
    case when slug='venue-2' then null when slug='venue-13' then now()+interval '1 day' else now() end
  from public.restaurants;
insert into private.menu_guide_items(restaurant_id,id,section_id,section,section_order,sort_order,name,price_egp,image)
  select restaurant_id,gen_random_uuid(),gen_random_uuid(),'Menu',1,0,'Private',80,''
  from private.menu_guides where slug not in ('venue-1','venue-3');
insert into private.menu_guide_items
  select restaurant_id,('10000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid,
    case when n=1 then '20000000-0000-0000-0000-000000000001'::uuid
         else '20000000-0000-0000-0000-000000000002'::uuid end,
    case when n=1 then 'Second' else 'First' end,
    case when n=1 then 2 else 1 end,case when n=2 then 1 else 0 end,'Dish '||n,n*10,'image'
  from private.menu_guides cross join generate_series(4,1,-1) n where slug='venue-1';

set local role anon;
do $$
declare venue uuid:='00000000-0000-0000-0000-000000000001';
begin
  assert not exists(select from public.restaurants);
  assert (select count(*)=1 from public.list_menu_guides());
  assert (select to_jsonb(g)=jsonb_build_object('id',venue,'slug','venue-1','name','Editorial venue-1',
    'zone','nabq','cuisines',array['grill'],'cuisine_label','Grill','logo','logo','cover_image','cover')
    from public.list_menu_guides() g);
  assert (select array_agg(i.name)=array['Dish 3','Dish 4','Dish 2','Dish 1'] from public.menu_guide_items(venue) i);
  assert (select bool_and(i.restaurant_id=venue and i.price_egp>0 and
    (to_jsonb(i)-array['id','restaurant_id','section_id','section','name','price_egp','image'])='{}'::jsonb)
    from public.menu_guide_items(venue) i);
  assert not exists(select from public.menu_guide_items(null));
  assert not exists(select from public.menu_guide_items(gen_random_uuid()));
  for n in 2..13 loop
    assert not exists(select from public.menu_guide_items(('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid));
  end loop;
end $$;
reset role;
set local role authenticated;
do $$ begin
  assert (select count(*)=1 from public.list_menu_guides());
  perform set_config('test.food','private',true);
  assert not exists(select from public.list_menu_guides());
  assert not exists(select from public.menu_guide_items('00000000-0000-0000-0000-000000000001'));
end $$;
reset role;
set local test.food='visible';

do $$
declare venue uuid:='00000000-0000-0000-0000-000000000001'; change text;
begin
  assert (select not is_active and not is_open and onboarding_status='draft' from public.restaurants where id=venue);
  -- Restoring a previously ineligible listing cannot reveal a stale import.
  update public.restaurants set onboarding_status='draft' where slug='venue-8';
  delete from private.removed_partners where kind='restaurant';
  delete from private.purchase_branches;
  assert (select count(*)=1 from public.list_menu_guides());
  insert into private.removed_partners values('driver',venue);
  delete from private.removed_partners where kind='driver';
  update public.restaurants set phone='updated' where id=venue;
  assert (select count(*)=1 from public.list_menu_guides());
  foreach change in array array[
    'is_active=true','is_open=true','onboarding_status=''rejected''','slug=''new''',
    'name=''Changed''','zone=''hadaba''','vertical_id=''grocery''','merchant_type=''own_brand'''
  ] loop
    update private.menu_guides set published_at=now() where restaurant_id=venue;
    assert (select count(*)=1 from public.list_menu_guides());
    execute 'update public.restaurants set '||change||' where id=$1' using venue;
    assert (select published_at is null from private.menu_guides where restaurant_id=venue),change;
    update public.restaurants set is_active=false,is_open=false,onboarding_status='draft',
      slug='venue-1',name='Application 1',zone='nabq',vertical_id='food',merchant_type='third_party' where id=venue;
    assert not exists(select from public.list_menu_guides()),change;
    assert not exists(select from public.menu_guide_items(venue)),change;
  end loop;
  update private.menu_guides set published_at=now() where restaurant_id=venue;
  insert into private.removed_partners values('restaurant',venue);
  delete from private.removed_partners where kind='restaurant' and record_id=venue;
  assert not exists(select from public.menu_guide_items(venue));
  update private.menu_guides set published_at=now() where restaurant_id=venue;
  insert into private.purchase_branches values(venue);
  delete from private.purchase_branches where restaurant_id=venue;
  assert not exists(select from public.list_menu_guides());
  delete from public.restaurants where id=venue;
  assert not exists(select from private.menu_guides where restaurant_id=venue);
  assert not exists(select from private.menu_guide_items where restaurant_id=venue);
end $$;
delete from private.menu_guides;
\ir ../../scripts/rollback-343-menu-guides.sql
do $$ begin
  assert to_regprocedure('public.list_menu_guides()') is null;
  assert to_regclass('private.menu_guides') is null;
end $$;
rollback;
