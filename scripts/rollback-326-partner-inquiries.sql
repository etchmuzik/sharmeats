-- Takes away what 326_partner_inquiries.sql added, with every inquiry in it.
-- Copy private.partner_inquiries somewhere safe first. Run it as one transaction.
begin;
drop function public.submit_partner_inquiry(text,text,text,text,text,text,boolean), public.get_partner_inquiry_status(text),
  public.admin_partner_inquiries(boolean), public.admin_set_partner_inquiry(uuid,text);
drop table private.partner_inquiries;
commit;
notify pgrst,'reload schema';
