-- Run before rolling back 339. Preserve existing payees and audit history.
drop function if exists public.admin_set_store_pickup_payee(uuid,text,text,text,text);
notify pgrst,'reload schema';
