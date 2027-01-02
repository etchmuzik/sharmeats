-- Takes away what 346_join_prepared_listing.sql added: the Join page stops asking
-- whether a place is one we already list. Listings made meanwhile stay.
begin;
set local lock_timeout='4s';
do $undo$
declare def text:=pg_get_functiondef('public.partner_join_begin(uuid,text,jsonb)'::regprocedure); step text[];
begin
  foreach step slice 1 in array array[[$a$known private.partner_joins; address text;$a$,$b$known private.partner_joins; address text; near jsonb;$b$],[$a$    clean:=jsonb_build_object('name',person,'shop',shop,$a$,$b$    -- 346: perhaps a listing we already prepared. The person says so, or says it isn't.
    if p_kind='restaurant' and p_details->'different' is distinct from 'true'::jsonb then
      near:=private.listings_like(shop,mobile);
      if near<>'[]'::jsonb then raise exception 'MAYBE_LISTED' using errcode='23514',detail=near::text; end if;
    end if;
    clean:=jsonb_build_object('name',person,'shop',shop,$b$]] loop
    if length(def)-length(replace(def,step[2],''))<>length(step[2]) then raise exception 'Unexpected body'; end if;
    def:=replace(def,step[2],step[1]);
  end loop;
  execute def;
end $undo$;
drop function private.listings_like(text,text);
notify pgrst,'reload schema';
commit;
