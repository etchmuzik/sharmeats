-- Stops new partner inquiries. Nothing is deleted: the saved ones, their private
-- links and the admin list keep working, so everyone who asked still gets a call.
-- The page then says that it could not confirm, and offers WhatsApp.
-- To open again: grant execute on the same function to anon, authenticated.
revoke execute on function public.submit_partner_inquiry(text,text,text,text,text,text,boolean) from public, anon, authenticated;
notify pgrst,'reload schema';
