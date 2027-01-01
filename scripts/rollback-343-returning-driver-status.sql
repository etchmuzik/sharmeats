-- Takes back 343_returning_driver_status.sql: the sign-up day's answer again.
begin;
do $undo$
declare
  def text:=pg_get_functiondef('public.partner_join_finish(uuid,uuid)'::regprocedure);
  added text:=$b$    who:=j.profile_id; record:=j.record_id;
    doubt:=case when j.kind<>'driver' then j.waits_for_team when not private.driver_can_work(who) then coalesce(j.waits_for_team,'team') end;$b$;
begin
  if strpos(def,added)=0 then raise exception 'Unexpected body: partner_join_finish'; end if;
  execute replace(def,added,'    who:=j.profile_id; record:=j.record_id; doubt:=j.waits_for_team;');
end $undo$;
commit;
