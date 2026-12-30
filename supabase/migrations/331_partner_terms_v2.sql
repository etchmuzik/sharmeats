-- The partner terms changed on December 30, 2026: the three business papers
-- can follow after a restaurant opens. New sign-ups record the new version.
--
-- The earlier version stays valid. Nobody who accepted it is asked again, and
-- an application or claim made from a page that was still open goes through.
-- Undo: scripts/rollback-331-partner-terms.sql.
set local lock_timeout='3s';

create function private.partner_terms_known(p_version text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_version in ('2026-07-24-merchant-v1','2026-12-30-merchant-v2'),false)
$$;
revoke all on function private.partner_terms_known(text) from public,anon,authenticated;

-- One exact comparison changes in each function, whatever else a newer version
-- holds. Anything unexpected stops the migration.
do $patch$
declare
  step record; src text; was text; becomes text;
begin
  for step in select * from (values
    ('public.accept_partner_terms(uuid,text)','p_terms_version'),
    ('public.admin_decide_restaurant_claim(uuid,boolean,text)','c.terms_version'),
    ('public.admin_verify_claim_authority(uuid,text)','c.terms_version'),
    ('private.guard_partner_claim()','new.terms_version'),
    ('private.guard_partner_publication()','new.terms_version'),
    ('public.claim_review_status(uuid)','c.terms_version')
  ) as change(signature,version) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if step.signature='public.claim_review_status(uuid)' then
      was:=step.version||$a$='2026-07-24-merchant-v1'$a$;
      becomes:='private.partner_terms_known('||step.version||')';
    else
      was:=step.version||$a$ is distinct from '2026-07-24-merchant-v1'$a$;
      becomes:='not private.partner_terms_known('||step.version||')';
    end if;
    if length(src)-length(replace(src,was,''))<>length(was) or length(src)-length(replace(src,'merchant-v1',''))<>length('merchant-v1') then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,was,becomes);
  end loop;
end $patch$;

notify pgrst,'reload schema';
