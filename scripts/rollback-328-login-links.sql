-- Takes away what 328_login_links.sql added. Run it as one transaction, after
-- the admin-accounts function and the admin dashboard are back on the version
-- before it. Links already sent stop working. Logins and passwords stay as
-- they are, and so does the log of who made them. The key of
-- private.on_the_spot_onboardings also stays, because it only allows more.
begin;
drop function public.require_login_admin(), public.admin_begin_login(text,uuid,uuid,text,boolean),
  public.admin_cancel_login_link(uuid), public.admin_login_status(text), public.open_login_link(text),
  private.login_link_open(private.login_links), private.login_belongs(text,uuid,uuid);
drop table private.login_links;
commit;
notify pgrst,'reload schema';
