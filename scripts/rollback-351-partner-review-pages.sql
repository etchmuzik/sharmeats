-- Restore the previous dashboard first. No reviews or applications change.
drop function public.admin_onboarding_page(text,integer,uuid),
  public.admin_kyc_page(boolean,integer,text,uuid);
drop function private.partner_review_summary(uuid);
notify pgrst,'reload schema';
