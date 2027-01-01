-- A driver who comes back to the Join page with the same number gets a new link.
-- The answer also says whether they wait for the team, and that came from the day
-- they signed up. It now says how things stand today: approved since, or stopped.
set local lock_timeout='4s';
do $patch$
declare
  def text:=pg_get_functiondef('public.partner_join_finish(uuid,uuid)'::regprocedure);
  was text:='    who:=j.profile_id; record:=j.record_id; doubt:=j.waits_for_team;';
begin
  if length(def)-length(replace(def,was,''))<>length(was) then raise exception 'Unexpected body: partner_join_finish'; end if;
  execute replace(def,was,$b$    who:=j.profile_id; record:=j.record_id;
    doubt:=case when j.kind<>'driver' then j.waits_for_team when not private.driver_can_work(who) then coalesce(j.waits_for_team,'team') end;$b$);
end $patch$;
