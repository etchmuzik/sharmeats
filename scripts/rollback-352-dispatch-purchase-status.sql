-- Restore the previous dashboard first. No order or purchase data is changed.
drop function if exists public.dispatch_purchase_status();
notify pgrst,'reload schema';
