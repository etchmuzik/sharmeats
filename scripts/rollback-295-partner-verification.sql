-- Execute in one transaction with the pre-release captured definitions and ACLs.
-- Remove 296 first. Refuse to discard any review created since rollout.
do $$ begin
  if exists(select from private.claim_verifications) then
    raise exception 'Review records exist. Preserve them and review rollback manually.';
  end if;
end $$;
drop trigger partner_staff_guard on public.merchant_staff;
drop trigger partner_publication_guard on public.restaurants;
drop trigger partner_payout_guard on public.restaurants;
drop trigger partner_claim_guard on public.restaurant_claims;
drop trigger stamp_partner_evidence on public.kyc_documents;
drop function private.guard_partner_staff(),private.guard_partner_publication(),
  private.guard_partner_payout(),private.guard_partner_claim(),private.stamp_partner_evidence();
drop function public.admin_verify_claim_authority(uuid,text),public.claim_review_status(uuid),
  public.submit_claim_evidence(uuid,text,text,text,text,text,text);
drop table private.claim_verifications;
drop function private.assert_partner_ready(public.restaurants),private.partner_payee_ready(public.restaurants);
drop function private.partner_documents_ready(uuid,text),private.partner_mobile(text);
drop function public.require_partner_admin(),private.partner_login(uuid,text[]);
-- Restore captured ACLs on admin_link_merchant_staff and merchant_staff. Restore
-- public.admin_decide_restaurant_claim, public.approve_restaurant and
-- public.review_kyc_document from the same pre-release backup before commit.
