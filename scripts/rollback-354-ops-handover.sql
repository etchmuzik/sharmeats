drop function public.ops_waiting_position(uuid);
-- Preserve follow-ups and events behind private schema grants.
drop function public.ops_handover(boolean,int),public.save_ops_handover(uuid,int,text,uuid,uuid,timestamptz,text,boolean);
drop function private.shift_assignees(boolean);
notify pgrst,'reload schema';
