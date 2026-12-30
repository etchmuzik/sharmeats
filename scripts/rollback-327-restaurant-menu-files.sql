-- Switches off what 327_restaurant_menu_files.sql added. Run it as one transaction,
-- after putting the previous dashboards back. The files and their list are kept:
-- with the policies gone, only the service role can open them.
begin;
drop trigger if exists link_menu_files on public.merchant_staff;
drop policy if exists "menu_files_add" on storage.objects;
drop policy if exists "menu_files_read" on storage.objects;
drop function if exists private.link_menu_files();
drop function if exists public.admin_mark_menu_files(uuid[], boolean);
drop function if exists public.admin_menu_files(uuid);
drop function if exists public.menu_file_to_remove(uuid);
drop function if exists public.my_menu_files(uuid);
drop function if exists public.forget_menu_file(uuid);
drop function if exists public.record_menu_file(uuid, text, text, text, bigint);
drop function if exists public.can_read_menu_file(text);
drop function if exists public.can_add_menu_file(text);
drop function if exists private.menu_sender(uuid, text);
drop function if exists private.menu_admin(uuid);
notify pgrst, 'reload schema';
commit;
