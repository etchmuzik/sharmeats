-- Within the same transaction as restoring these five verified pre-release
-- definitions from the backup: public.provision_driver, admin_set_driver_state,
-- my_driver_state, nearest_drivers and private.driver_can_work. Do this before 295.
drop trigger driver_document_review on public.kyc_documents;
drop function private.driver_document_submitted();
drop trigger driver_offer_guard on public.order_assignments;
drop trigger driver_availability_guard on public.drivers;
drop function private.guard_driver_offer(), private.guard_driver_availability(), public.admin_rider_readiness();
-- Drop after restoring nearest_drivers.
drop function private.driver_slot_free(uuid,uuid);
notify pgrst,'reload schema';
