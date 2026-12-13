-- New applications, claims and KYC reviews only. No backfill or external calls.
-- Keep the original claim identifiers and published terms. Authorizing document
-- submission is separate from giving someone the keys to a restaurant.
create function private.partner_login(p_user uuid, p_roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select from public.users u join auth.users a on a.id=u.id
    where u.id=p_user and u.role::text=any(p_roles) and u.is_blocked is false
      and a.is_anonymous is false and a.email_confirmed_at is not null
      and nullif(btrim(a.email),'') is not null and a.deleted_at is null
      and (a.banned_until is null or a.banned_until<=now())
  )
$$;
revoke all on function private.partner_login(uuid,text[]) from public,anon,authenticated;

create function public.require_partner_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_admin();
  if not private.partner_login(auth.uid(),array['admin']) then
    raise exception 'NOT_AUTHORIZED' using errcode='23514';
  end if;
end $$;
revoke all on function public.require_partner_admin() from public,anon;
grant execute on function public.require_partner_admin() to authenticated;

create function private.partner_mobile(p_number text) returns text
language sql immutable set search_path = '' as $$
  with cleaned as (
    select regexp_replace(translate(p_number,'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹','01234567890123456789'),
                          '[[:space:]().-]','','g') as digits
  )
  select '+20'||substring(digits from '^(?:[+]20|0020|20|0)?(1[0125][0-9]{8})$') from cleaned
$$;
revoke all on function private.partner_mobile(text) from public,anon,authenticated;

-- Client-supplied timestamps cannot push replacements behind a prior approval.
create function private.stamp_partner_evidence() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null then new.created_at:=clock_timestamp(); end if;
  return new;
end $$;
revoke all on function private.stamp_partner_evidence() from public,anon,authenticated;
create trigger stamp_partner_evidence before insert on public.kyc_documents
for each row execute function private.stamp_partner_evidence();

-- Superseded documents, empty file references and unreviewed records never count.
create function private.partner_documents_ready(p_id uuid,p_kind text) returns boolean
language sql stable security definer set search_path = '' as $$
  select count(*)=3 and bool_and(latest.status='approved' and latest.reviewed_by is not null
    and exists(select from storage.objects o where o.bucket_id='kyc' and o.name=latest.storage_path))
  from (
    select distinct on (doc_type) doc_type,status,reviewed_by,storage_path
    from public.kyc_documents
    where subject_id=p_id and subject_type::text=p_kind and doc_type=any(
      case p_kind when 'restaurant' then array['commercial_reg','tax_card','food_license']
                  when 'driver' then array['national_id','driving_license','vehicle_reg']
                  else array[]::text[] end)
    order by doc_type,created_at desc,id desc
  ) latest
$$;
revoke all on function private.partner_documents_ready(uuid,text) from public,anon,authenticated;

create or replace function public.review_kyc_document(p_document_id uuid,p_approve boolean,p_note text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare doc public.kyc_documents%rowtype;
begin
  perform public.require_partner_admin();
  if p_approve is null then raise exception 'DECISION_REQUIRED' using errcode='23514'; end if;
  select * into doc from public.kyc_documents where id=p_document_id for update;
  if not found then raise exception 'DOCUMENT_NOT_FOUND' using errcode='23514'; end if;
  if p_approve then
    if exists(select from public.kyc_documents k where k.subject_type=doc.subject_type
       and k.subject_id=doc.subject_id and k.doc_type=doc.doc_type
       and (k.created_at,k.id)>(doc.created_at,doc.id)) then
      raise exception 'DOCUMENT_SUPERSEDED' using errcode='23514';
    end if;
    if not exists(select from storage.objects where bucket_id='kyc' and name=doc.storage_path) then
      raise exception 'DOCUMENT_NOT_FOUND' using errcode='23514';
    end if;
  end if;
  update public.kyc_documents set status=case when p_approve then 'approved' else 'rejected' end::public.kyc_doc_status,
    review_note=nullif(btrim(p_note),''),reviewed_by=auth.uid(),reviewed_at=now() where id=p_document_id;
  if not p_approve and doc.subject_type='driver' then
    update public.drivers set is_verified=false where id=doc.subject_id;
  end if;
end $$;
revoke all on function public.review_kyc_document(uuid,boolean,text) from public,anon;
grant execute on function public.review_kyc_document(uuid,boolean,text) to authenticated;

create function private.partner_payee_ready(r public.restaurants) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(nullif(btrim(r.payout_holder),'') is not null and case r.payout_method
    when 'bank' then nullif(btrim(r.payout_bank_name),'') is not null and
      upper(regexp_replace(r.payout_iban,'[[:space:]]','','g')) ~ '^EG[0-9]{27}$'
    when 'wallet' then private.partner_mobile(r.payout_wallet) is not null
    when 'instapay' then nullif(btrim(r.payout_wallet),'') is not null
    else false end,false)
$$;
revoke all on function private.partner_payee_ready(public.restaurants) from public,anon,authenticated;

-- No profile can become an owner through the legacy create-and-link shortcut.
-- Authenticated merchants must still be able to apply for a NEW, private draft.
revoke all on function public.admin_link_merchant_staff(text,uuid,text) from public,anon,authenticated;
revoke insert,update,delete on public.merchant_staff from public,anon,authenticated;

create table private.claim_verifications (
  claim_id uuid primary key references public.restaurant_claims(id) on delete cascade,
  verified_by uuid not null,
  verified_at timestamptz not null default now(),
  proof_reference text not null check(length(btrim(proof_reference)) between 6 and 160),
  verified_email text not null,
  holder text,
  wallet text,
  bank_name text,
  iban text
);
alter table private.claim_verifications enable row level security;
revoke all on table private.claim_verifications from public,anon,authenticated;

create function private.guard_partner_claim() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.users where id=new.profile_id for update;
  if auth.uid() is distinct from new.profile_id or not private.partner_login(new.profile_id,array['customer'])
    or exists(select from public.merchant_staff where profile_id=new.profile_id)
    or exists(select from public.drivers where profile_id=new.profile_id) then
    raise exception 'NOT_ELIGIBLE' using errcode='23514';
  end if;
  if new.terms_version is distinct from '2026-07-24-merchant-v1' then raise exception 'TERMS_REQUIRED' using errcode='23514'; end if;
  if not exists(select from public.restaurants where id=new.restaurant_id and merchant_type='third_party'
      and vertical_id='food' and onboarding_status in ('draft','live','approved')) then
    raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514';
  end if;
  new.contact_phone:=private.partner_mobile(new.contact_phone);
  if new.contact_phone is null then raise exception 'INVALID_PHONE' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function private.guard_partner_claim() from public,anon,authenticated;
create trigger partner_claim_guard before insert on public.restaurant_claims
for each row execute function private.guard_partner_claim();

-- Verify against independently sourced business evidence before accepting
-- documents. No grants, role changes, payout edits or visibility changes here.
create function public.admin_verify_claim_authority(p_claim_id uuid,p_reference text) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.restaurant_claims%rowtype;
begin
  perform public.require_partner_admin();
  select * into c from public.restaurant_claims where id=p_claim_id and status='pending' for update;
  if not found then raise exception 'CLAIM_NOT_PENDING' using errcode='23514'; end if;
  if not private.partner_login(c.profile_id,array['customer']) or c.terms_version is distinct from '2026-07-24-merchant-v1'
    then raise exception 'NOT_ELIGIBLE' using errcode='23514'; end if;
  perform 1 from public.restaurants where id=c.restaurant_id and not is_active and vertical_id='food'
    and merchant_type='third_party' and onboarding_status in ('draft','live','approved') for update;
  if not found then raise exception 'HIDE_BEFORE_LINK' using errcode='23514'; end if;
  if exists(select from public.merchant_staff where restaurant_id=c.restaurant_id)
    then raise exception 'ALREADY_CLAIMED' using errcode='23514'; end if;
  if exists(select from private.claim_verifications v join public.restaurant_claims other on other.id=v.claim_id
    where other.restaurant_id=c.restaurant_id and other.status='pending' and other.id<>p_claim_id)
    then raise exception 'OTHER_REVIEW_PENDING' using errcode='23514'; end if;
  if coalesce(length(btrim(p_reference)),0) not between 6 and 160 then
    raise exception 'PROOF_REQUIRED' using errcode='23514';
  end if;
  insert into private.claim_verifications(claim_id,verified_by,proof_reference,verified_email)
    select c.id,auth.uid(),btrim(p_reference),a.email from auth.users a where a.id=c.profile_id
    on conflict (claim_id) do nothing;
end $$;
revoke all on function public.admin_verify_claim_authority(uuid,text) from public,anon;
grant execute on function public.admin_verify_claim_authority(uuid,text) to authenticated;

-- Only the screened applicant may submit or inspect their own evidence.
-- No access to other applicants, existing payout details, orders or menu writes.
create function public.claim_review_status(p_claim_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.restaurant_claims%rowtype; v private.claim_verifications%rowtype; admin_view boolean;
begin
  select * into c from public.restaurant_claims where id=p_claim_id and status='pending';
  if not found then raise exception 'CLAIM_NOT_PENDING' using errcode='23514'; end if;
  admin_view:=auth.uid() is distinct from c.profile_id;
  if admin_view then perform public.require_partner_admin();
  elsif not private.partner_login(c.profile_id,array['customer']) then raise exception 'NOT_ELIGIBLE' using errcode='23514';
  end if;
  select * into v from private.claim_verifications where claim_id=c.id;
  return jsonb_build_object(
    'verified',v.claim_id is not null,
    'email',case when admin_view then (select a.email from auth.users a where a.id=c.profile_id) end,
    'account_ready',private.partner_login(c.profile_id,array['customer'])
      and c.terms_version='2026-07-24-merchant-v1'
      and (v.claim_id is null or v.verified_email=(select a.email from auth.users a where a.id=c.profile_id)),
    'payout_ready',v.wallet is not null or v.iban is not null,
    'method',case when v.iban is not null then 'bank' else 'wallet' end,
    'holder',case when admin_view then v.holder end,
    'last4',case when admin_view then right(coalesce(v.wallet,v.iban),4) end,
    'priced_menu',case when admin_view then exists(select from public.menu_items where restaurant_id=c.restaurant_id and is_available and price_egp>0) end,
    'docs',coalesce((select jsonb_object_agg(d.doc_type,d.status) from (
      select distinct on (doc_type) doc_type,status,storage_path,created_at from public.kyc_documents
      where subject_id=c.restaurant_id and subject_type='restaurant'
      order by doc_type,created_at desc,id desc
    ) d where d.doc_type in ('commercial_reg','tax_card','food_license') and d.created_at>=v.verified_at and d.storage_path like c.profile_id::text||'/%'),'{}'::jsonb)
  );
end $$;
revoke all on function public.claim_review_status(uuid) from public,anon;
grant execute on function public.claim_review_status(uuid) to authenticated;

create function public.submit_claim_evidence(p_claim_id uuid,p_doc_type text default null,p_path text default null,
  p_holder text default null,p_wallet text default null,p_bank_name text default null,p_iban text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare c public.restaurant_claims%rowtype; mobile text:=private.partner_mobile(p_wallet);
  account text:=upper(regexp_replace(p_iban,'[[:space:]]','','g'));
begin
  select * into c from public.restaurant_claims where id=p_claim_id and profile_id=auth.uid() and status='pending' for update;
  if not found or not private.partner_login(auth.uid(),array['customer'])
    or not exists(select from private.claim_verifications v join auth.users a on a.id=c.profile_id
      where v.claim_id=c.id and v.verified_email=a.email) then
    raise exception 'PROOF_REQUIRED' using errcode='23514';
  end if;
  perform 1 from public.restaurants where id=c.restaurant_id and not is_active for update;
  if not found or exists(select from public.merchant_staff where restaurant_id=c.restaurant_id) then
    raise exception 'ALREADY_CLAIMED' using errcode='23514';
  end if;
  if p_doc_type is not null then
    if p_doc_type not in ('commercial_reg','tax_card','food_license') or p_path is null
      or p_path !~ ('^'||auth.uid()::text||'/restaurant-'||p_doc_type||'-[0-9]+[.](jpg|png|webp)$')
      or not exists(select from storage.objects where bucket_id='kyc' and name=p_path) then
      raise exception 'DOCUMENT_NOT_FOUND' using errcode='23514';
    end if;
    if exists(select from public.kyc_documents where storage_path=p_path) then raise exception 'ALREADY_INDEXED' using errcode='23514'; end if;
    insert into public.kyc_documents(subject_type,subject_id,doc_type,storage_path)
    values ('restaurant',c.restaurant_id,p_doc_type,p_path);
  else
    if coalesce(length(btrim(p_holder)),0) not between 2 and 120
       or (p_iban is null and mobile is null)
       or (p_iban is not null and (account !~ '^EG[0-9]{27}$' or coalesce(length(btrim(p_bank_name)),0) not between 2 and 120 or p_wallet is not null))
    then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;
    update private.claim_verifications set wallet=mobile,holder=btrim(p_holder),
      iban=account, bank_name=case when account is not null then btrim(p_bank_name) end
      where claim_id=c.id and wallet is null and iban is null;
    if not found then raise exception 'PAYOUT_LOCKED' using errcode='23514'; end if;
  end if;
end $$;
revoke all on function public.submit_claim_evidence(uuid,text,text,text,text,text,text) from public,anon;
grant execute on function public.submit_claim_evidence(uuid,text,text,text,text,text,text) to authenticated;

create function private.assert_partner_ready(venue public.restaurants) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.partner_documents_ready(venue.id,'restaurant') then raise exception 'KYC_INCOMPLETE' using errcode='23514'; end if;
  if not exists(select from public.menu_items m where m.restaurant_id=venue.id and m.is_available and m.price_egp>0) then
    raise exception 'MENU_EMPTY' using errcode='23514';
  end if;
  if not exists(select from public.merchant_staff s where s.restaurant_id=venue.id and s.staff_role in ('owner','manager')
    and private.partner_login(s.profile_id,array['merchant_staff'])) then
    raise exception 'MERCHANT_LOGIN_REQUIRED' using errcode='23514';
  end if;
  if venue.terms_accepted_at is null or nullif(btrim(venue.terms_version),'') is null then
    raise exception 'TERMS_REQUIRED' using errcode='23514';
  end if;
  if not private.partner_payee_ready(venue) then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;
end $$;
revoke all on function private.assert_partner_ready(public.restaurants) from public,anon,authenticated;

-- Approval and publication can never implicitly start intake. Prevent a stale
-- admin editor or a hidden listing (including legacy default-open imports)
-- from taking orders before an authorized kitchen operator explicitly opens it.
create function private.guard_partner_publication() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.vertical_id<>'food' or new.merchant_type<>'third_party' then return new; end if;
  if tg_op='INSERT' then
    if new.onboarding_status='submitted' then
      if not private.partner_login(auth.uid(),array['customer']) then raise exception 'NOT_ELIGIBLE' using errcode='23514'; end if;
      if new.terms_version is distinct from '2026-07-24-merchant-v1' then raise exception 'TERMS_REQUIRED' using errcode='23514'; end if;
      if not private.partner_payee_ready(new) then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;
    end if;
    new.is_active:=false;
    new.is_open:=false;
    return new;
  end if;
  if not new.is_active then
    if new.is_open and not old.is_open then raise exception 'PARTNER_HIDDEN' using errcode='23514'; end if;
    new.is_open:=false;
  elsif not old.is_active then
    perform public.require_partner_admin();
    if new.onboarding_status not in ('approved','live') then raise exception 'APPROVAL_REQUIRED' using errcode='23514'; end if;
    if new.is_open then raise exception 'PUBLISH_CLOSED' using errcode='23514'; end if;
    perform private.assert_partner_ready(new);
  elsif not old.is_open and new.is_open then
    if not private.partner_login(auth.uid(),array['merchant_staff']) or not exists (
      select from public.merchant_staff where profile_id=auth.uid() and restaurant_id=old.id and staff_role in ('owner','manager')
    ) then raise exception 'MERCHANT_LOGIN_REQUIRED' using errcode='23514'; end if;
    if new.onboarding_status not in ('approved','live') then raise exception 'APPROVAL_REQUIRED' using errcode='23514'; end if;
    if new.onboarding_status='approved' then perform private.assert_partner_ready(new); end if;
  end if;
  return new;
end $$;
revoke all on function private.guard_partner_publication() from public,anon,authenticated;
create trigger partner_publication_guard before insert or update of is_open,is_active
on public.restaurants for each row execute function private.guard_partner_publication();

-- Customer claims are never a payout-change mechanism. No user-facing write
-- may redirect a live payee or bypass admin review after approval.
create function private.guard_partner_payout() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if;
  if public.auth_role()::text='admin' then perform public.require_partner_admin(); return new; end if;
  if old.is_active or old.onboarding_status not in ('submitted','rejected')
    or not private.partner_login(auth.uid(),array['merchant_staff'])
    or not exists(select from public.merchant_staff where restaurant_id=old.id and profile_id=auth.uid() and staff_role='owner')
    or not private.partner_payee_ready(new) then
    raise exception 'PAYOUT_REVIEW_REQUIRED' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_partner_payout() from public,anon,authenticated;
create trigger partner_payout_guard before update of payout_method,payout_holder,payout_bank_name,payout_iban,payout_wallet
on public.restaurants for each row execute function private.guard_partner_payout();

-- Both self-application and claim writers hit this check under a profile lock.
create function private.guard_partner_staff() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then return new; end if;
  perform 1 from public.users where id=new.profile_id for update;
  if not private.partner_login(new.profile_id,array['customer','merchant_staff'])
     or exists(select from public.drivers where profile_id=new.profile_id) then
     raise exception 'NOT_ELIGIBLE' using errcode='23514';
  end if;
  if auth.uid()<>new.profile_id then
    perform public.require_partner_admin();
  elsif new.staff_role<>'owner' or not private.partner_login(new.profile_id,array['customer'])
     or not exists(select from public.restaurants where id=new.restaurant_id and onboarding_status='submitted' and not is_active and not is_open)
     or exists(select from public.merchant_staff where profile_id=new.profile_id or restaurant_id=new.restaurant_id)
     or exists(select from public.restaurant_claims where profile_id=new.profile_id and status='pending') then
    raise exception 'NOT_ELIGIBLE' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_partner_staff() from public,anon,authenticated;
create trigger partner_staff_guard before insert or update of restaurant_id,profile_id,staff_role
on public.merchant_staff for each row execute function private.guard_partner_staff();

create or replace function public.approve_restaurant(p_restaurant_id uuid,p_decision text,p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare venue public.restaurants%rowtype;
begin
  perform public.require_partner_admin();
  select * into venue from public.restaurants where id=p_restaurant_id and onboarding_status in ('submitted','rejected')
    and not is_active and merchant_type='third_party' and vertical_id='food' for update;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  if p_decision='approve' then
    -- The publication trigger checks the documents, account, menu, terms and payout.
    update public.restaurants set onboarding_status='approved',is_active=true,is_open=false,
      onboarding_rejection_reason=null,updated_at=now() where id=venue.id;
  elsif p_decision='reject' then
    if nullif(btrim(p_reason),'') is null then raise exception 'REASON_REQUIRED' using errcode='23514'; end if;
    update public.restaurants set onboarding_status='rejected',is_active=false,is_open=false,
      onboarding_rejection_reason=btrim(p_reason),updated_at=now() where id=venue.id;
  else raise exception 'INVALID_DECISION' using errcode='23514';
  end if;
end $$;
revoke all on function public.approve_restaurant(uuid,text,text) from public,anon;
grant execute on function public.approve_restaurant(uuid,text,text) to authenticated;

create or replace function public.admin_decide_restaurant_claim(
  p_claim_id uuid,p_approve boolean,p_reason text default null
) returns table(decided_claim uuid,decided_status text,restaurant_name text,other_claims_closed integer)
language plpgsql security definer set search_path = '' as $$
declare c public.restaurant_claims%rowtype; venue public.restaurants%rowtype;
  v private.claim_verifications%rowtype; closed_count int:=0;
begin
  perform public.require_partner_admin();
  if p_approve is null then raise exception 'DECISION_REQUIRED' using errcode='23514'; end if;
  if length(p_reason)>500 then raise exception 'REASON_TOO_LONG' using errcode='23514'; end if;
  select * into c from public.restaurant_claims where id=p_claim_id and status='pending' for update;
  if not found then raise exception 'CLAIM_NOT_PENDING' using errcode='23514'; end if;
  select * into strict venue from public.restaurants where id=c.restaurant_id for update;
  if not p_approve then
    if nullif(btrim(p_reason),'') is null then raise exception 'REASON_REQUIRED' using errcode='23514'; end if;
    update public.restaurant_claims set status='rejected',decision_reason=btrim(p_reason),decided_by=auth.uid(),decided_at=now()
      where id=c.id;
    return query select c.id,'rejected'::text,venue.name,0;
    return;
  end if;
  perform 1 from public.users where id=c.profile_id for update;
  perform 1 from auth.users where id=c.profile_id for share;
  if not private.partner_login(c.profile_id,array['customer']) then raise exception 'NOT_ELIGIBLE' using errcode='23514'; end if;
  if c.terms_version is distinct from '2026-07-24-merchant-v1' then raise exception 'TERMS_REQUIRED' using errcode='23514'; end if;
  if venue.is_active or venue.vertical_id<>'food' or venue.merchant_type<>'third_party'
    or venue.onboarding_status not in ('draft','live','approved') then raise exception 'HIDE_BEFORE_LINK' using errcode='23514'; end if;
  if exists(select from public.merchant_staff where restaurant_id=c.restaurant_id) then raise exception 'ALREADY_CLAIMED' using errcode='23514'; end if;
  if exists(select from public.merchant_staff where profile_id=c.profile_id) then raise exception 'ALREADY_A_MERCHANT' using errcode='23514'; end if;
  select * into v from private.claim_verifications where claim_id=c.id;
  if not found or v.verified_email is distinct from (select a.email from auth.users a where a.id=c.profile_id) then
    raise exception 'PROOF_REQUIRED' using errcode='23514';
  end if;
  if v.wallet is null and v.iban is null then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;
  if (venue.payout_method is not null or venue.payout_holder is not null or venue.payout_wallet is not null
    or venue.payout_iban is not null or venue.payout_bank_name is not null)
    and (venue.payout_holder is distinct from v.holder
      or venue.payout_method is distinct from (case when v.iban is not null then 'bank' else 'wallet' end)
      or upper(regexp_replace(venue.payout_iban,'[[:space:]]','','g')) is distinct from v.iban
      or venue.payout_bank_name is distinct from v.bank_name
      or private.partner_mobile(venue.payout_wallet) is distinct from v.wallet) then
    raise exception 'PAYOUT_REVIEW_REQUIRED' using errcode='23514';
  end if;
  if (select count(*) from jsonb_each(public.claim_review_status(c.id)->'docs') d where d.value='"approved"'::jsonb)<3 then
    raise exception 'KYC_INCOMPLETE' using errcode='23514';
  end if;
  update public.restaurants set is_open=false,onboarding_status='approved',
    payout_method=coalesce(payout_method,case when v.iban is not null then 'bank' else 'wallet' end),
    payout_wallet=coalesce(payout_wallet,v.wallet),payout_holder=coalesce(payout_holder,v.holder),
    payout_bank_name=coalesce(payout_bank_name,v.bank_name),payout_iban=coalesce(payout_iban,v.iban),
    terms_version=case when terms_accepted_at is null then c.terms_version else terms_version end,
    terms_accepted_at=coalesce(terms_accepted_at,c.created_at)
    where id=c.restaurant_id returning * into venue;
  insert into public.merchant_staff(profile_id,restaurant_id,staff_role) values(c.profile_id,c.restaurant_id,c.claimant_role);
  update public.users set role='merchant_staff',updated_at=now() where id=c.profile_id;
  perform private.assert_partner_ready(venue);
  update public.restaurant_claims set status='approved',decision_reason=null,decided_by=auth.uid(),decided_at=now() where id=c.id;
  update public.restaurant_claims set status='rejected',decision_reason='Another account was approved for this restaurant.',
    decided_by=auth.uid(),decided_at=now() where restaurant_id=c.restaurant_id and status='pending' and id<>c.id;
  get diagnostics closed_count=row_count;
  return query select c.id,'approved'::text,venue.name,closed_count;
end $$;
revoke all on function public.admin_decide_restaurant_claim(uuid,boolean,text) from public,anon;
grant execute on function public.admin_decide_restaurant_claim(uuid,boolean,text) to authenticated;

notify pgrst,'reload schema';
