-- Takes away what 331_partner_terms_v2.sql added, so only the July terms are
-- accepted. Put the earlier terms page and dashboard back first: a sign-up that
-- sends the December version would be refused. Refuses while anyone is on the
-- December version, because their application could not go on. Run as one transaction.
begin;
do $undo$
declare
  step record; src text; added text; was text;
begin
  if exists(select from public.restaurants where terms_version='2026-12-30-merchant-v2' and onboarding_status not in ('approved','live'))
     or exists(select from public.restaurant_claims where terms_version='2026-12-30-merchant-v2' and status='pending') then
    raise exception 'Someone waiting for approval accepted the December terms';
  end if;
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
      added:='private.partner_terms_known('||step.version||')';
      was:=step.version||$a$='2026-07-24-merchant-v1'$a$;
    else
      added:='not private.partner_terms_known('||step.version||')';
      was:=step.version||$a$ is distinct from '2026-07-24-merchant-v1'$a$;
    end if;
    if strpos(src,added)=0 then raise exception 'Unexpected body: %',step.signature; end if;
    execute replace(src,added,was);
  end loop;
end $undo$;
drop function private.partner_terms_known(text);
commit;
notify pgrst,'reload schema';
