-- Undo 354 first. Never cascade into active handover data.
drop function public.ops_shift_attention(), public.ops_find(text,text,int), public.ops_scorecard_orders(uuid,int,text,int);
drop function private.require_shift_operator();
notify pgrst,'reload schema';
