-- For an empty installation, after reverting the customer reader. Unpublish
-- individual guides by clearing published_at to retain the editorial work.
set local lock_timeout = '4s';
lock table private.menu_guides in access exclusive mode;
do $$ begin
  if exists(select from private.menu_guides) then
    raise exception 'Menu guides exist. Preserve or export them before rollback.';
  end if;
end $$;
drop function public.menu_guide_items(uuid);
drop function public.list_menu_guides();
drop trigger retire_menu_guide on public.restaurants;
drop trigger retire_menu_guide on private.removed_partners;
drop trigger retire_menu_guide_on_restore on private.removed_partners;
drop trigger retire_menu_guide on private.purchase_branches;
drop function private.retire_menu_guide();
drop table private.menu_guide_items, private.menu_guides;
notify pgrst,'reload schema';
