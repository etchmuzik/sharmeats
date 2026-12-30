-- Takes away what 329_restaurant_papers_optional.sql added, so the three papers
-- are needed again. To ask for papers again without undoing anything, use the
-- switch on the Onboarding page instead. Run as one transaction.
begin;
do $undo$
declare
  step record; src text;
begin
  for step in select * from (values
    ('private.assert_partner_ready(public.restaurants)','private.restaurant_papers_missing(venue.id)','not private.partner_documents_ready(venue.id,''restaurant'')'),
    ('public.admin_decide_restaurant_claim(uuid,boolean,text)',E'private.restaurant_papers_required()\n    and ',''),
    ('public.claim_review_status(uuid)',E'\n    ''docs_required'',private.restaurant_papers_required(),',''),
    ('public.partner_onboarding_checklist(uuid)',E'''docs_required'', private.restaurant_papers_required(),\n    ','')
  ) as change(signature,added,was) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if strpos(src,step.added)=0 then raise exception 'Unexpected body: %',step.signature; end if;
    execute replace(src,step.added,step.was);
  end loop;
end $undo$;
drop function public.admin_partner_applicant(uuid), public.admin_restaurants_missing_papers(), public.admin_set_restaurant_papers_required(boolean),
  private.restaurant_papers_missing(uuid), private.restaurant_papers_required();
drop table private.restaurant_papers_excused;
delete from public.platform_settings where key='restaurant_papers_required';
commit;
notify pgrst,'reload schema';
