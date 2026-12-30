-- Puts back what 321_document_review.sql changed. Run it as one transaction.
begin;
drop policy "kyc_read_own_or_admin" on storage.objects;
create policy "kyc_read_own_or_admin" on storage.objects for select to authenticated using (
  bucket_id='kyc' and ((storage.foldername(name))[1]=(auth.uid())::text or public.auth_role()='admin'::public.app_role)
);
drop policy kyc_documents_select on public.kyc_documents;
create policy kyc_documents_select on public.kyc_documents for select using (
  (select public.auth_role())='admin'::public.app_role
  or (subject_type='driver' and exists(select 1 from public.drivers d
      where d.id=kyc_documents.subject_id and d.profile_id=(select auth.uid())))
  or (subject_type='restaurant' and public.is_merchant_staff(subject_id))
);
create or replace function public.my_kyc_documents(p_subject_type public.kyc_subject_type,p_subject_id uuid)
returns setof public.kyc_documents language sql stable security definer set search_path = public,pg_temp as $$
  select k.* from public.kyc_documents k
   where k.subject_type=p_subject_type and k.subject_id=p_subject_id
     and (
       (p_subject_type='driver' and exists(select 1 from public.drivers d where d.id=p_subject_id and d.profile_id=auth.uid()))
       or (p_subject_type='restaurant' and public.is_merchant_staff(p_subject_id))
       or coalesce(public.auth_role()::text,'')='admin'
     )
   order by k.created_at desc;
$$;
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
create or replace function private.partner_documents_ready(p_id uuid,p_kind text) returns boolean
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
create or replace function public.claim_review_status(p_claim_id uuid) returns jsonb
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
drop function public.can_review_documents();
notify pgrst,'reload schema';
commit;
