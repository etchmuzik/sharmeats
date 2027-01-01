-- Explicitly published retail brochures, separate from licensed sellers and
-- orderable stock. No links to restaurant IDs, user data, addresses or carts.
-- The default installation has no stores or products to display.
set local lock_timeout='4s';

create table private.store_catalogues (
  store text primary key check (store in ('market','groceries','pharmacy')),
  edition uuid not null default gen_random_uuid(),
  published_at timestamptz
);
create table private.store_catalogue_products (
  store text not null references private.store_catalogues(store) on delete cascade,
  sku text primary key check (
    sku ~ '^SE-(MA|GR|PH)-[0-9A-F]{14}$' and
    split_part(sku,'-',2)=case store when 'market' then 'MA' when 'groceries' then 'GR' else 'PH' end
  ),
  position integer not null check (position>=0),
  section text not null check (btrim(section)<>''),
  section_ar text not null check (btrim(section_ar)<>''),
  name text not null check (btrim(name)<>''),
  unit text not null check (btrim(unit)<>''),
  price_egp integer not null check (price_egp between 1 and 10000),
  photo text check (photo ~ '^[0-9a-f]{64}[.](png|jpg|webp)$'),
  description text not null check (length(btrim(description)) between 1 and 600),
  description_ar text not null check (length(btrim(description_ar)) between 1 and 600),
  unique (store,position),
  -- Personal care and hygiene only. No medicines, prescriptions or health data.
  check (store<>'pharmacy' or section in ('Soap and body wash','Oral care','Hair care',
    'Deodorants','Period care','Skin care','Tissues and wipes'))
);
alter table private.store_catalogues enable row level security;
alter table private.store_catalogue_products enable row level security;
revoke all on private.store_catalogues,private.store_catalogue_products from public,anon,authenticated,service_role;

-- Freeze a published edition. Withdraw before replacing product copy, then
-- assign a fresh edition on publication so old cursors cannot mix snapshots.
create function private.check_store_publication() returns trigger
language plpgsql security definer set search_path='' as $$
declare published boolean;
begin
  if tg_table_name='store_catalogues' then
    if new.published_at is distinct from old.published_at and new.published_at is not null then
      new.edition:=gen_random_uuid();
    end if;
    return new;
  end if;
  if tg_op<>'INSERT' then
    select c.published_at is not null into published from private.store_catalogues c where c.store=old.store for share;
    if published then raise exception 'Withdraw this catalogue before editing it.' using errcode='23514'; end if;
  end if;
  if tg_op<>'DELETE' then
    select c.published_at is not null into published from private.store_catalogues c where c.store=new.store for share;
    if published then raise exception 'Withdraw this catalogue before editing it.' using errcode='23514'; end if;
    return new;
  end if;
  return old;
end $$;
revoke all on function private.check_store_publication() from public,anon,authenticated,service_role;
create trigger store_edition before update of published_at on private.store_catalogues
  for each row execute function private.check_store_publication();
create trigger store_publication before insert or update or delete on private.store_catalogue_products
  for each row execute function private.check_store_publication();

create function public.list_store_catalogues()
returns table(store text,edition uuid,product_count int)
language sql stable security definer set search_path='' as $$
  select c.store,c.edition,count(*)::int
    from private.store_catalogues c join private.store_catalogue_products p on p.store=c.store
   where c.published_at<=statement_timestamp()
   group by c.store,c.edition
   order by case c.store when 'market' then 1 when 'groceries' then 2 else 3 end
$$;

create function public.store_catalogue_products(p_store text,p_edition uuid,p_after integer default -1)
returns table(store text,sku text,"position" integer,section text,section_ar text,name text,unit text,
              price_egp integer,photo text,description text,description_ar text)
language sql stable security definer set search_path='' as $$
  select p.store,p.sku,p.position,p.section,p.section_ar,p.name,p.unit,p.price_egp,p.photo,p.description,p.description_ar
    from private.store_catalogues c join private.store_catalogue_products p on p.store=c.store
   where c.store=p_store and c.edition=p_edition and c.published_at<=statement_timestamp()
     and p_after>=-1 and p.position>p_after
   order by p.position
   limit 250
$$;
revoke all on function public.list_store_catalogues(),public.store_catalogue_products(text,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.list_store_catalogues(),public.store_catalogue_products(text,uuid,integer)
  to anon,authenticated;
notify pgrst,'reload schema';
