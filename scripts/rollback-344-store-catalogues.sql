-- Roll back an empty installation in one transaction. For an existing
-- catalogue, clear published_at to remove the listing and preserve its copy.
set local lock_timeout='4s';
lock table private.store_catalogues in access exclusive mode;
do $$ begin
  if exists(select from private.store_catalogues) then
    raise exception 'Store catalogues exist. Preserve them before rollback.';
  end if;
end $$;
drop function public.store_catalogue_products(text,uuid,integer);
drop function public.list_store_catalogues();
drop table private.store_catalogue_products, private.store_catalogues;
drop function private.check_store_publication();
notify pgrst,'reload schema';
