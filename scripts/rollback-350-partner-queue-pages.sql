-- Restore the prior admin dashboard first. No records change.
drop function public.admin_partner_board_page(integer,text,uuid),
  public.admin_partner_inquiries_page(boolean,integer),public.admin_claims_page(text,integer,uuid);
notify pgrst,'reload schema';
