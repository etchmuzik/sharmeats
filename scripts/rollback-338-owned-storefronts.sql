-- Removes only the browse resolver. No warehouse or order data was changed.
set local lock_timeout = '4s';
drop function if exists public.resolve_owned_storefronts(text, uuid);

notify pgrst, 'reload schema';
