-- Undoes migration 336. Dishes that owners confirmed stay on their menus.
begin;
set local lock_timeout = '3s';
drop function if exists public.confirm_read_menu(uuid, uuid, jsonb, uuid[], text);
drop table if exists private.menu_confirmations;
delete from public.platform_settings where key = 'menu_reading';
notify pgrst, 'reload schema';
commit;
