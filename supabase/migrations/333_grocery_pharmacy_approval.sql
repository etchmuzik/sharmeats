-- Groceries and pharmacies are approved the way restaurants are.
--
-- Until now approve_restaurant and the counter sign-up took food only, and the
-- publication guard skipped every other service, so a grocery or pharmacy row
-- could be switched on with no owner, terms, payout, stock or map pin.
--
-- What a grocery or pharmacy needs before customers can see it, and again each
-- time it opens:
--   the five things a restaurant needs (login, terms, payout, priced stock, pin)
--   an item that can really be ordered: prescription items don't count (306)
--     and whose required options can really be chosen
--   a recorded decision on which papers that service must show, and those papers
--   a delivery fee of its own in every active area, the same flat fee as Food's
--
-- No product of either service is on sale before an admin has reviewed it, and
-- any change to it needs a new review. So neither can carry medicine or another
-- restricted product unseen. A pharmacy sells personal care and hygiene only. Its
-- list of papers must hold the pharmacy licence, and the platform owner signs off
-- the approved licence. A new licence photo needs a new sign-off.
--
-- An approval given while a service is private counts for the private stage only.
-- When the service goes public its shops are hidden and wait for a new approval.
--
-- Nothing here decides the papers or a fee: both stay empty until an admin fills
-- them, and until then the shop can't be approved. The two sample shops from the
-- catalogue trial can never be shown, opened or given a login.
--
-- It changes no stock, restock time or fee that is there today. If a grocery or
-- pharmacy is already visible, approved or selling, it stops and changes nothing.
-- What each shop looked like before is kept in private.shop_snapshots, and the undo
-- script keeps that and every decision, sign-off and review.
--
-- Food keeps its checks. Restaurant claims stay food only, because the only
-- unclaimed listings of the other services are the samples. No launch stage
-- changes: 154 still decides who sees a service. Nothing is shown or opened.
-- Run as one transaction. Undo: scripts/rollback-333-grocery-pharmacy-approval.sql.
set local lock_timeout='3s';

-- Sample shops -----------------------------------------------------------------
create table if not exists private.sample_shops(restaurant_id uuid primary key references public.restaurants(id) on delete cascade);
alter table private.sample_shops enable row level security;
revoke all on private.sample_shops from public,anon,authenticated;
insert into private.sample_shops
  select r.id from public.restaurants r
  where r.slug in ('naama-market-grocery','sharks-bay-pharmacy') and r.vertical_id in ('grocery','pharmacy')
    and not r.is_active and not exists(select from public.merchant_staff s where s.restaurant_id=r.id)
  on conflict do nothing;

-- What a shop looked like before these rules changed it. No link to the shop, so
-- neither deleting a shop nor undoing 333 loses it. "stock" lists every product.
create table if not exists private.shop_snapshots(
  id bigint generated always as identity primary key,
  taken_at timestamptz not null default now(),
  reason text not null,
  restaurant_id uuid not null,
  vertical_id text not null,
  is_active boolean not null,
  is_open boolean not null,
  onboarding_status text,
  stock jsonb not null
);
alter table private.shop_snapshots enable row level security;
revoke all on private.shop_snapshots from public,anon,authenticated;
create function private.snapshot_shops(p_restaurant_ids uuid[],p_reason text) returns void
language sql security definer set search_path = '' as $$
  insert into private.shop_snapshots(reason,restaurant_id,vertical_id,is_active,is_open,onboarding_status,stock)
  select p_reason,r.id,r.vertical_id,r.is_active,r.is_open,r.onboarding_status,
    coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'is_available',i.is_available,'restock_at',i.restock_at) order by i.id)
      from public.menu_items i where i.restaurant_id=r.id),'[]'::jsonb)
  from public.restaurants r where r.id=any(p_restaurant_ids)
$$;
revoke all on function private.snapshot_shops(uuid[],text) from public,anon,authenticated;
do $before$ begin
  perform private.snapshot_shops(array(select id from public.restaurants where vertical_id in ('grocery','pharmacy')),'before 333');
end $before$;

create function private.guard_sample_shop() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists(select from private.sample_shops where restaurant_id=
      (to_jsonb(new)->>case tg_table_name when 'restaurants' then 'id' else 'restaurant_id' end)::uuid) then
    raise exception 'SAMPLE_SHOP' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_sample_shop() from public,anon,authenticated;
create trigger guard_sample_shop before update of is_active,is_open on public.restaurants
for each row when (new.is_active or new.is_open) execute function private.guard_sample_shop();
create trigger guard_sample_shop before insert or update of restaurant_id on public.merchant_staff
for each row execute function private.guard_sample_shop();

-- Papers: which ones each service must show, decided by an admin ----------------
-- The newest row counts and older ones stay as the record. No row: not decided.
create table if not exists private.service_paper_decisions(
  id bigint generated always as identity primary key,
  vertical_id text not null references public.verticals(id) check (vertical_id in ('grocery','pharmacy')),
  required_docs text[] not null check (required_docs <@ array['commercial_reg','tax_card','food_license','pharmacy_license','pharmacist_license']),
  decided_by uuid not null,
  decided_at timestamptz not null default now(),
  constraint pharmacy_shows_its_licence check (vertical_id<>'pharmacy' or 'pharmacy_license'=any(required_docs))
);
alter table private.service_paper_decisions enable row level security;
revoke all on private.service_paper_decisions from public,anon,authenticated;

create function private.service_papers(p_vertical_id text) returns text[]
language sql stable security definer set search_path = '' as $$
  select required_docs from private.service_paper_decisions where vertical_id=p_vertical_id order by id desc limit 1
$$;

-- As in 295: only the newest photo of each paper counts, and its file must exist.
create function private.service_papers_missing(p_restaurant_id uuid,p_docs text[]) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(d order by d),'{}') from unnest(p_docs) d
  where not exists(
    select from (select k.status,k.reviewed_by,k.storage_path from public.kyc_documents k
      where k.subject_type::text='restaurant' and k.subject_id=p_restaurant_id and k.doc_type=d
      order by k.created_at desc,k.id desc limit 1) latest
    where latest.status::text='approved' and latest.reviewed_by is not null
      and exists(select from storage.objects o where o.bucket_id='kyc' and o.name=latest.storage_path))
$$;

create function public.admin_decide_service_papers(p_vertical_id text,p_required_docs text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  -- An empty list means "no papers first". Null is no decision.
  if p_vertical_id is null or p_vertical_id not in ('grocery','pharmacy') or p_required_docs is null
     or array_position(p_required_docs,null) is not null
     or not p_required_docs <@ array['commercial_reg','tax_card','food_license','pharmacy_license','pharmacist_license'] then
    raise exception 'DECISION_REQUIRED' using errcode='23514';
  end if;
  -- What a pharmacy must show is the platform owner's decision, and the licence is always on it.
  if p_vertical_id='pharmacy' then
    if not public.is_platform_owner(auth.uid()) then raise exception 'OWNER_REQUIRED' using errcode='23514'; end if;
    if not 'pharmacy_license'=any(p_required_docs) then raise exception 'PHARMACY_LICENCE_REQUIRED' using errcode='23514'; end if;
  end if;
  insert into private.service_paper_decisions(vertical_id,required_docs,decided_by)
    values(p_vertical_id,array(select distinct unnest(p_required_docs) order by 1),auth.uid());
end $$;

-- A pharmacy's licence and its pharmacist's can be photographed like the other papers.
do $papers$
declare
  item record; def text;
  was text:=$a$'food_license'::text$a$; becomes text:=$b$'food_license'::text, 'pharmacy_license'::text, 'pharmacist_license'::text$b$;
begin
  select pg_get_constraintdef(oid) into strict def from pg_constraint
    where conrelid='public.kyc_documents'::regclass and conname='kyc_documents_subject_doc_type_check';
  -- The undo script leaves this part in place.
  if position('pharmacy_license' in def)>0 then return; end if;
  if length(def)-length(replace(def,was,''))<>length(was) then raise exception 'Unexpected paper types'; end if;
  alter table public.kyc_documents drop constraint kyc_documents_subject_doc_type_check;
  execute 'alter table public.kyc_documents add constraint kyc_documents_subject_doc_type_check '||replace(def,was,becomes);
  for item in select * from (values
    ('public.kyc_documents'::regclass,'kyc_documents_insert',was,becomes),
    ('storage.objects'::regclass,'kyc_upload_own','|food_license)','|food_license|pharmacy_license|pharmacist_license)')
  ) as change(tab,pol,old,new) loop
    select pg_get_expr(polwithcheck,polrelid) into strict def from pg_policy where polrelid=item.tab and polname=item.pol;
    if length(def)-length(replace(def,item.old,''))<>length(item.old) then raise exception 'Unexpected policy: %',item.pol; end if;
    execute format('alter policy %I on %s with check (%s)',item.pol,item.tab,replace(def,item.old,item.new));
  end loop;
end $papers$;

-- Delivery fees -----------------------------------------------------------------
-- A grocery or pharmacy takes Food's flat fee of the same area: its own rule, with
-- the same amounts, no charge by distance and no free delivery over a basket.
create function private.service_fee_matches(p_vertical_id text,p_zone public.zone_type) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from public.delivery_fee_rules s join public.delivery_fee_rules f on f.zone_id=s.zone_id and f.vertical_id='food'
    where s.zone_id=p_zone and s.vertical_id=p_vertical_id and s.base_fee>0 and s.base_fee=f.base_fee and s.min_fee=f.min_fee
      and s.per_km_fee=0 and s.free_over is null)
$$;
-- The active areas where that is not so. No active area at all is a gap too.
create function private.service_fee_gaps(p_vertical_id text) returns text[]
language sql stable security definer set search_path = '' as $$
  select case when count(*)=0 then array['no_active_area']
    else coalesce(array_agg(z.id::text order by z.id::text) filter (where not private.service_fee_matches(p_vertical_id,z.id)),'{}') end
  from public.zones z where z.is_active
$$;

-- Signed-off pharmacy papers, and reviewed products of both services --------------
-- These rows are the record, so they have no link that would delete them.
create table if not exists private.shop_signoffs(
  id bigint generated always as identity primary key,
  restaurant_id uuid not null,
  licence_document_id uuid not null,
  reference text not null check (char_length(reference) between 3 and 500),
  signed_by uuid not null,
  signed_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  withdrawn_by uuid,
  withdrawn_reason text
);
create unique index if not exists shop_signoffs_current on private.shop_signoffs(restaurant_id) where withdrawn_at is null;
-- Which product was reviewed, as what, by whom. A voided row stays as the record.
create table if not exists private.product_reviews(
  id bigint generated always as identity primary key,
  item_id uuid not null,
  restaurant_id uuid not null,
  category text not null check (category in ('food_drink','household','personal_care','hygiene')),
  reviewed_name text not null,
  reviewed_version text not null,
  reviewed_by uuid not null,
  reviewed_at timestamptz not null default now(),
  voided_at timestamptz
);
create unique index if not exists product_reviews_current on private.product_reviews(item_id) where voided_at is null;
alter table private.shop_signoffs enable row level security;
alter table private.product_reviews enable row level security;
revoke all on private.shop_signoffs,private.product_reviews from public,anon,authenticated;

create function private.latest_licence(p_restaurant_id uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select k.id from public.kyc_documents k where k.subject_type::text='restaurant' and k.subject_id=p_restaurant_id
    and k.doc_type='pharmacy_license' order by k.created_at desc,k.id desc limit 1
$$;
-- A sign-off is for the licence photo that was approved then, not for a later one.
create function private.pharmacy_signed_off(p_restaurant_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from private.shop_signoffs s where s.restaurant_id=p_restaurant_id and s.withdrawn_at is null
    and s.licence_document_id=private.latest_licence(p_restaurant_id))
$$;
create function private.product_reviewed(p_item_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from private.product_reviews where item_id=p_item_id and voided_at is null)
$$;
create function private.needs_product_review(p_restaurant_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from public.restaurants where id=p_restaurant_id and vertical_id in ('grocery','pharmacy'))
$$;
-- What a product of each service may be reviewed as. There is no word here for
-- medicine, alcohol, tobacco or vapes, so nothing can be passed as one.
create function private.product_categories(p_vertical_id text) returns text[]
language sql immutable set search_path = '' as $$
  select case p_vertical_id when 'grocery' then array['food_drink','household','personal_care','hygiene']
    when 'pharmacy' then array['personal_care','hygiene'] else '{}'::text[] end
$$;

-- An unreviewed shop product is never on sale, whichever way it was written:
-- the menu editor, a file import, a sync or the restock timer. Checkout and every
-- customer list already read is_available and restock_at, so they need no change.
-- It runs after the other triggers, hence the name.
create function private.guard_shop_product() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not private.needs_product_review(new.restaurant_id) then return new; end if;
  -- A product that was changed isn't the one that was reviewed, nor is a new one
  -- written under the id of a deleted one.
  if tg_op='INSERT' or (new.name,new.description,new.image,new.unit,new.sku,new.barcode,new.flags,new.requires_prescription,new.restaurant_id)
     is distinct from (old.name,old.description,old.image,old.unit,old.sku,old.barcode,old.flags,old.requires_prescription,old.restaurant_id) then
    update private.product_reviews set voided_at=now() where item_id=new.id and voided_at is null;
  end if;
  if new.requires_prescription or not private.product_reviewed(new.id) then
    new.is_available:=false;
    new.restock_at:=null;
  end if;
  return new;
end $$;
create trigger zz_guard_shop_product before insert or update on public.menu_items
for each row execute function private.guard_shop_product();

-- The same when its options change: "with tablets" would be a new product. Price
-- and stock of an option are the shop's own business.
create function private.guard_shop_options() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  was jsonb:=case when tg_op<>'INSERT' then to_jsonb(old)-array['price_delta_egp','is_available','restock_at','sort_order'] end;
  becomes jsonb:=case when tg_op<>'DELETE' then to_jsonb(new)-array['price_delta_egp','is_available','restock_at','sort_order'] end;
  touched uuid[];
begin
  if was is not distinct from becomes then return null; end if;
  if tg_table_name='modifiers' then touched:=array[(was->>'item_id')::uuid,(becomes->>'item_id')::uuid];
  else select array_agg(m.item_id) into touched from public.modifiers m where m.id in ((was->>'modifier_id')::uuid,(becomes->>'modifier_id')::uuid);
  end if;
  -- Waits for a review that is being saved, so an option can't slip in beside it.
  perform from public.menu_items i where i.id=any(touched) and private.needs_product_review(i.restaurant_id) order by i.id for update;
  update private.product_reviews r set voided_at=now() from public.menu_items i
    where i.id=r.item_id and i.id=any(touched) and r.voided_at is null and private.needs_product_review(i.restaurant_id);
  -- The trigger above takes it off sale. A paused product may hold a restock time
  -- that would bring it back by itself, so it is touched too.
  if found then update public.menu_items set is_available=false where id=any(touched) and (is_available or restock_at is not null); end if;
  return null;
end $$;
create trigger guard_shop_options after insert or update or delete on public.modifiers
for each row execute function private.guard_shop_options();
create trigger guard_shop_options after insert or update or delete on public.modifier_options
for each row execute function private.guard_shop_options();

-- What the reviewer saw. A product edited in the meantime is refused, not reviewed.
create function private.product_version(p_item_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select md5(jsonb_build_array(i.name,i.description,i.image,i.unit,i.sku,i.barcode,i.flags,i.requires_prescription,
    (select jsonb_agg(jsonb_build_array(m.name,m.subtitle,(select jsonb_agg(jsonb_build_array(o.name,o.subtitle,o.image) order by o.id)
      from public.modifier_options o where o.modifier_id=m.id)) order by m.id) from public.modifiers m where m.item_id=i.id))::text)
  from public.menu_items i where i.id=p_item_id
$$;

create function public.admin_shop_products(p_restaurant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  if not private.needs_product_review(p_restaurant_id) then raise exception 'SHOP_REQUIRED' using errcode='23514'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'description',i.description,'image',i.image,'unit',i.unit,
      'barcode',i.barcode,'price_egp',i.price_egp,'on_sale',i.is_available,'prescription',i.requires_prescription,
      'options',coalesce((select jsonb_agg(m.name||': '||o.name order by m.sort_order,o.sort_order,o.id) from public.modifiers m
        join public.modifier_options o on o.modifier_id=m.id where m.item_id=i.id),'[]'::jsonb),
      'category',(select r.category from private.product_reviews r where r.item_id=i.id and r.voided_at is null),
      'version',private.product_version(i.id)) order by i.name,i.id)
    from public.menu_items i where i.restaurant_id=p_restaurant_id),'[]'::jsonb);
end $$;

-- p_products is [{"id","version"}], each as the reviewer saw it. One that changed
-- since then stops them all. A null category takes the reviews back, and the
-- products off sale.
create function public.admin_review_products(p_restaurant_id uuid,p_products jsonb,p_category text) returns integer
language plpgsql security definer set search_path = '' as $$
declare service text; item public.menu_items; asked record; done integer:=0;
begin
  perform private.require_admin_with_code();
  select vertical_id into service from public.restaurants where id=p_restaurant_id and vertical_id in ('grocery','pharmacy') for update;
  if not found then raise exception 'SHOP_REQUIRED' using errcode='23514'; end if;
  if jsonb_typeof(p_products) is distinct from 'array' or jsonb_array_length(p_products) not between 1 and 100 then
    raise exception 'PRODUCTS_REQUIRED' using errcode='23514';
  end if;
  if p_category is not null and not p_category=any(private.product_categories(service)) then
    raise exception 'CATEGORY_REQUIRED' using errcode='23514';
  end if;
  for asked in select distinct (x->>'id')::uuid as id,x->>'version' as version from jsonb_array_elements(p_products) x order by 1 loop
    select * into item from public.menu_items where id=asked.id and restaurant_id=p_restaurant_id for update;
    if not found then raise exception 'PRODUCT_NOT_FOUND' using errcode='23514'; end if;
    if p_category is not null then
      if item.requires_prescription then raise exception 'NO_MEDICINE' using errcode='23514'; end if;
      if asked.version is distinct from private.product_version(item.id) then
        raise exception 'PRODUCT_CHANGED' using errcode='23514',detail=item.name;
      end if;
    end if;
    update private.product_reviews set voided_at=now() where item_id=item.id and voided_at is null;
    if p_category is null then update public.menu_items set is_available=false where id=item.id and (is_available or restock_at is not null);
    else insert into private.product_reviews(item_id,restaurant_id,category,reviewed_name,reviewed_version,reviewed_by)
      values(item.id,p_restaurant_id,p_category,item.name,asked.version,auth.uid());
    end if;
    done:=done+1;
  end loop;
  return done;
end $$;

-- Only the platform owner, with the code, after seeing the approved licence.
create function public.admin_sign_off_pharmacy(p_restaurant_id uuid,p_reference text) returns void
language plpgsql security definer set search_path = '' as $$
declare papers text[]:=private.service_papers('pharmacy');
begin
  perform private.require_admin_with_code();
  if not public.is_platform_owner(auth.uid()) then raise exception 'OWNER_REQUIRED' using errcode='23514'; end if;
  perform from public.restaurants where id=p_restaurant_id and vertical_id='pharmacy' for update;
  if not found or exists(select from private.sample_shops where restaurant_id=p_restaurant_id) then
    raise exception 'PHARMACY_REQUIRED' using errcode='23514';
  end if;
  if papers is null then raise exception 'PAPERS_DECISION_REQUIRED' using errcode='23514'; end if;
  if not 'pharmacy_license'=any(papers) then raise exception 'PHARMACY_LICENCE_REQUIRED' using errcode='23514'; end if;
  if private.service_papers_missing(p_restaurant_id,papers)<>'{}' then raise exception 'KYC_INCOMPLETE' using errcode='23514'; end if;
  if p_reference is null or char_length(btrim(p_reference)) not between 3 and 500 then raise exception 'REFERENCE_REQUIRED' using errcode='23514'; end if;
  update private.shop_signoffs set withdrawn_at=now(),withdrawn_by=auth.uid(),withdrawn_reason='Replaced by a newer sign-off'
    where restaurant_id=p_restaurant_id and withdrawn_at is null;
  insert into private.shop_signoffs(restaurant_id,licence_document_id,reference,signed_by)
    values(p_restaurant_id,private.latest_licence(p_restaurant_id),btrim(p_reference),auth.uid());
end $$;

-- Taking it back hides the pharmacy at once, and it waits for approval again.
create function public.admin_withdraw_pharmacy_sign_off(p_restaurant_id uuid,p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  if p_reason is null or char_length(btrim(p_reason)) not between 3 and 500 then raise exception 'REASON_REQUIRED' using errcode='23514'; end if;
  perform from public.restaurants where id=p_restaurant_id for update;
  update private.shop_signoffs set withdrawn_at=now(),withdrawn_by=auth.uid(),withdrawn_reason=btrim(p_reason)
    where restaurant_id=p_restaurant_id and withdrawn_at is null;
  if not found then raise exception 'SIGNOFF_REQUIRED' using errcode='23514'; end if;
  update public.restaurants set is_active=false,is_open=false,onboarding_status='submitted'
    where id=p_restaurant_id and onboarding_status in ('approved','live');
end $$;

-- The rules ---------------------------------------------------------------------
-- A required group of options asks for at least one choice, more if it says so. It
-- counts different choices in stock now, as the app and place_order do.
create function private.required_options_in_stock(p_item_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists(select from public.modifiers m where m.item_id=p_item_id and m.required
    and (m.max_select<greatest(1,m.min_select) or
      (select count(*) from public.modifier_options o where o.modifier_id=m.id and public.option_in_stock(o))<greatest(1,m.min_select)))
$$;
-- A product that a customer could put in a basket right now.
create function private.shop_product_sellable(item public.menu_items) returns boolean
language sql stable security definer set search_path = '' as $$
  select item.price_egp>0 and not item.requires_prescription and public.item_in_stock(item)
    and private.product_reviewed(item.id) and private.required_options_in_stock(item.id)
$$;
create function private.assert_service_ready(venue public.restaurants) returns void
language plpgsql stable security definer set search_path = '' as $$
declare papers text[]:=private.service_papers(venue.vertical_id);
begin
  -- Imported rows are 'live' without anyone having approved them.
  if venue.onboarding_status is distinct from 'approved' then raise exception 'APPROVAL_REQUIRED' using errcode='23514'; end if;
  if papers is null then raise exception 'PAPERS_DECISION_REQUIRED' using errcode='23514'; end if;
  if private.service_papers_missing(venue.id,papers)<>'{}' then raise exception 'KYC_INCOMPLETE' using errcode='23514'; end if;
  if venue.vertical_id='pharmacy' then
    if not 'pharmacy_license'=any(papers) then raise exception 'PHARMACY_LICENCE_REQUIRED' using errcode='23514'; end if;
    if not private.pharmacy_signed_off(venue.id) then
      raise exception 'SIGNOFF_REQUIRED' using errcode='23514';
    end if;
  end if;
  if exists(select from public.menu_items m where m.restaurant_id=venue.id and public.item_in_stock(m) and not private.product_reviewed(m.id)) then
    raise exception 'PRODUCT_REVIEW_REQUIRED' using errcode='23514';
  end if;
  if not exists(select from public.menu_items m where m.restaurant_id=venue.id and private.shop_product_sellable(m)) then
    raise exception 'MENU_EMPTY' using errcode='23514';
  end if;
  if venue.geo is null then raise exception 'LOCATION_REQUIRED' using errcode='23514'; end if;
  if private.service_fee_gaps(venue.vertical_id)<>'{}' then
    raise exception 'DELIVERY_FEES_MISSING' using errcode='23514',detail=array_to_string(private.service_fee_gaps(venue.vertical_id),', ');
  end if;
end $$;

-- What the checklist adds for a grocery or pharmacy. Empty for food.
create function private.service_checklist(venue public.restaurants) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare papers text[]:=private.service_papers(venue.vertical_id); missing text[]:=private.service_papers_missing(venue.id,papers);
begin
  if venue.vertical_id='food' then return '{}'::jsonb; end if;
  return jsonb_build_object(
    'service',venue.vertical_id,
    'sample',exists(select from private.sample_shops s where s.restaurant_id=venue.id),
    'docs_decided',papers is not null,
    'docs_required',coalesce(papers<>'{}',true),
    'required_docs',to_jsonb(coalesce(papers,'{}')),
    'missing_docs',to_jsonb(missing),
    'docs_approved',coalesce(cardinality(papers),0)-cardinality(missing),
    'priced_items',(select count(*) from public.menu_items m where m.restaurant_id=venue.id and private.shop_product_sellable(m)),
    -- Reviewed, and waiting for the owner to put it on sale.
    'reviewed_off_sale',(select count(*) from public.menu_items m where m.restaurant_id=venue.id and not m.requires_prescription
      and private.product_reviewed(m.id) and not public.item_in_stock(m)),
    'options_sold_out',(select count(*) from public.menu_items m where m.restaurant_id=venue.id and public.item_in_stock(m)
      and private.product_reviewed(m.id) and not private.required_options_in_stock(m.id)),
    'unreviewed_products',(select count(*) from public.menu_items m where m.restaurant_id=venue.id and not m.requires_prescription
      and not private.product_reviewed(m.id)),
    'fee_gaps',to_jsonb(private.service_fee_gaps(venue.vertical_id)))
  || case when venue.vertical_id='pharmacy' then jsonb_build_object(
    'signed_off',private.pharmacy_signed_off(venue.id)) else '{}'::jsonb end;
end $$;

revoke all on function private.service_papers(text),private.service_papers_missing(uuid,text[]),private.service_fee_gaps(text),
  private.service_fee_matches(text,public.zone_type),private.latest_licence(uuid),private.pharmacy_signed_off(uuid),
  private.required_options_in_stock(uuid),private.shop_product_sellable(public.menu_items),
  private.assert_service_ready(public.restaurants),private.service_checklist(public.restaurants) from public,anon,authenticated;

-- Moving a shop to another service is a new application: it must be hidden
-- first, and an approval given for one service doesn't carry over.
create function private.guard_service_move() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.is_active or new.is_active then raise exception 'HIDE_BEFORE_MOVE' using errcode='23514'; end if;
  if new.onboarding_status in ('approved','live') then
    new.onboarding_status:=case when exists(select from public.merchant_staff where restaurant_id=new.id) then 'submitted' else 'draft' end;
  end if;
  return new;
end $$;
create trigger guard_service_move before update of vertical_id on public.restaurants
for each row when (new.vertical_id is distinct from old.vertical_id) execute function private.guard_service_move();

-- Nothing signed off or reviewed follows a shop to another service.
create function private.clear_shop_marks() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.shop_signoffs set withdrawn_at=now(),withdrawn_by=auth.uid(),withdrawn_reason='Moved to another service'
    where restaurant_id=new.id and withdrawn_at is null;
  update private.product_reviews r set voided_at=now() from public.menu_items i
    where i.id=r.item_id and i.restaurant_id=new.id and r.voided_at is null;
  -- Its products wait for a review in the new service. What was on sale is kept on record.
  if new.vertical_id in ('grocery','pharmacy') then
    if exists(select from public.menu_items where restaurant_id=new.id and (is_available or restock_at is not null)) then
      perform private.snapshot_shops(array[new.id],'moved from '||old.vertical_id);
      update public.menu_items set is_available=false,restock_at=null where restaurant_id=new.id and (is_available or restock_at is not null);
    end if;
  end if;
  return null;
end $$;
create trigger clear_shop_marks after update of vertical_id on public.restaurants
for each row when (new.vertical_id is distinct from old.vertical_id)
execute function private.clear_shop_marks();

-- Early access is a trial with a few known people. Going public would show the
-- trial's shops to everyone at that moment, so they are hidden and need a new
-- approval, given with the public in mind.
create function private.end_private_approvals() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.snapshot_shops(array(select r.id from public.restaurants r where r.vertical_id=new.id and r.is_active),'service went public');
  update public.restaurants set is_active=false,is_open=false,
      onboarding_status=case when onboarding_status not in ('approved','live') then onboarding_status
        when exists(select from public.merchant_staff s where s.restaurant_id=restaurants.id) then 'submitted' else 'draft' end
    where vertical_id=new.id and (is_active or onboarding_status in ('approved','live'))
      and not exists(select from private.sample_shops s where s.restaurant_id=restaurants.id);
  return null;
end $$;
create trigger end_private_approvals after update of launch_stage,is_active on public.verticals
for each row when (new.id in ('grocery','pharmacy') and new.is_active and new.launch_stage='public'
  and not (old.is_active and old.launch_stage='public')) execute function private.end_private_approvals();

revoke all on function private.guard_service_move(),private.clear_shop_marks(),private.end_private_approvals(),
  private.guard_shop_product(),private.guard_shop_options(),private.product_reviewed(uuid),private.needs_product_review(uuid),private.product_categories(text),
  private.product_version(uuid) from public,anon,authenticated;

-- After an undo and a new start, a review whose product changed in between is over.
update private.product_reviews set voided_at=now() where voided_at is null and reviewed_version is distinct from private.product_version(item_id);

-- Nothing is switched off for a shop that is already there. If one is visible,
-- approved or selling something unreviewed, a person has to look at it first.
do $legacy$
declare affected integer;
begin
  select count(*) into affected from public.restaurants r where r.vertical_id in ('grocery','pharmacy')
    and case when exists(select from private.sample_shops s where s.restaurant_id=r.id)
      then r.is_active or r.is_open or exists(select from public.merchant_staff m where m.restaurant_id=r.id)
      else r.is_active or r.is_open or r.onboarding_status in ('approved','live') or exists(select from public.menu_items i
        where i.restaurant_id=r.id and (i.is_available or i.restock_at is not null) and not private.product_reviewed(i.id)) end;
  if affected>0 then raise exception 'EXISTING_SHOPS: % grocery or pharmacy already visible, approved or selling. Nothing was changed.',affected; end if;
end $legacy$;

-- One exact line changes at a time, whatever else a newer version holds.
-- Anything unexpected stops the migration instead of overwriting it.
do $patch$
declare
  step record; src text;
begin
  for step in select * from (values
    -- Restaurants keep their own papers setting (329).
    (1,'private.assert_partner_ready(public.restaurants)',
     $a$if private.restaurant_papers_missing(venue.id) then$a$,
     $b$if venue.vertical_id='food' and private.restaurant_papers_missing(venue.id) then$b$),
    (2,'private.assert_partner_ready(public.restaurants)',
     $a$if not private.partner_payee_ready(venue) then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;$a$,
     $b$if not private.partner_payee_ready(venue) then raise exception 'PAYOUT_REQUIRED' using errcode='23514'; end if;
  if venue.vertical_id in ('grocery','pharmacy') then perform private.assert_service_ready(venue); end if;$b$),
    (3,'private.guard_partner_publication()',
     $a$if new.vertical_id<>'food' or new.merchant_type<>'third_party' then return new; end if;$a$,
     $b$if new.vertical_id not in ('grocery','pharmacy') and (new.vertical_id<>'food' or new.merchant_type<>'third_party') then return new; end if;$b$),
    (4,'private.guard_partner_publication()',
     $a$if new.onboarding_status='approved' then perform$a$,
     $b$if new.onboarding_status='approved' or new.vertical_id in ('grocery','pharmacy') then perform$b$),
    (5,'private.guard_partner_pin()',
     $a$and new.vertical_id='food' and new.merchant_type='third_party' then$a$,
     $b$and (new.vertical_id in ('grocery','pharmacy') or new.vertical_id='food' and new.merchant_type='third_party') then$b$),
    (6,'public.approve_restaurant(uuid,text,text)',
     $a$and merchant_type='third_party' and vertical_id='food' for update;$a$,
     $b$and merchant_type='third_party' and vertical_id in ('food','grocery','pharmacy') for update;$b$),
    (7,'public.partner_onboarding_checklist(uuid)',
     $a$    'visible', venue.is_active
  );$a$,
     $b$    'visible', venue.is_active
  ) || private.service_checklist(venue);$b$),
    (8,'public.admin_partner_applicant(uuid)',
     $a$x.vertical_id='food'$a$,
     $b$x.vertical_id=venue.vertical_id$b$),
    -- Checkout takes a grocery's or pharmacy's own fee, never another one. If its
    -- rule is gone or no longer Food's, it stops there instead of guessing.
    (9,'public.quote_delivery_fee(uuid,public.geography,integer)',
     $a$  -- Prefer a (zone, merchant-vertical) rule; fall back to (zone, null vertical).$a$,
     $b$  if v_vertical in ('grocery','pharmacy') and not private.service_fee_matches(v_vertical, v_zone) then
    raise exception 'DELIVERY_FEE_MISSING' using errcode = '23514';
  end if;

  -- Prefer a (zone, merchant-vertical) rule; fall back to (zone, null vertical).$b$),
    (10,'public.vertical_assignment_blockers(uuid,text)',
     $a$  select count(*) into v_n from public.orders$a$,
     $b$  if (select is_active from public.restaurants where id = p_restaurant_id) then
    code := 'MERCHANT_VISIBLE'; detail := 'hide the merchant first'; return next;
  end if;

  select count(*) into v_n from public.orders$b$),
    -- The owner is told why, instead of the switch quietly turning back.
    (11,'public.merchant_set_menu_item_available(uuid,boolean,timestamp with time zone,integer)',
     $a$ deadline:=private.menu_stock_deadline$a$,
     $b$ if (p_available or p_restock_at is not null or p_duration_minutes is not null) and private.needs_product_review(venue)
   and (item.requires_prescription or not private.product_reviewed(item.id)) then
   raise exception 'PRODUCT_REVIEW_REQUIRED' using errcode='23514'; end if;
 deadline:=private.menu_stock_deadline$b$)
  ) as change(n,signature,was,becomes) order by n loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if (length(src)-length(replace(src,step.was,'')))<>length(step.was) then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,step.was,step.becomes);
  end loop;
end $patch$;

-- The counter sign-up for a grocery or pharmacy. It runs the restaurant one, with
-- all its checks, and files the new hidden shop under its own service.
create function public.admin_onboard_shop_on_the_spot(
  p_vertical_id text, p_owner_profile_id uuid, p_owner_role text, p_proof_reference text,
  p_name text, p_phone text, p_zone text,
  p_lat double precision default null, p_lng double precision default null, p_address text default null,
  p_payout_method text default null, p_payout_holder text default null, p_payout_wallet text default null,
  p_payout_bank_name text default null, p_payout_iban text default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform public.require_partner_admin();
  if p_vertical_id is null or p_vertical_id not in ('grocery','pharmacy') then raise exception 'INVALID_SERVICE' using errcode='23514'; end if;
  if exists(select from public.restaurants r where lower(btrim(r.name))=lower(btrim(p_name)) and r.vertical_id=p_vertical_id
      and not exists(select from private.sample_shops s where s.restaurant_id=r.id)) then
    raise exception 'RESTAURANT_EXISTS' using errcode='23514';
  end if;
  v_id:=public.admin_onboard_restaurant_on_the_spot(p_owner_profile_id,p_owner_role,p_proof_reference,null,p_name,p_phone,p_zone,
    p_lat,p_lng,p_address,p_payout_method,p_payout_holder,p_payout_wallet,p_payout_bank_name,p_payout_iban);
  update public.restaurants set vertical_id=p_vertical_id,updated_at=now() where id=v_id;
  insert into public.merchant_vertical_events(restaurant_id,previous_vertical_id,new_vertical_id,reason,actor_user_id)
    values(v_id,'food',p_vertical_id,'Signed up in person for this service',auth.uid());
  return v_id;
end $$;

-- For the Onboarding page: what each service still waits for, whoever applies.
create function public.admin_service_readiness() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return (select jsonb_agg(jsonb_build_object(
      'service',v.id,
      'stage',public.vertical_effective_stage(v.id),
      'required_docs',(select to_jsonb(private.service_papers(v.id))),
      'fee_gaps',to_jsonb(private.service_fee_gaps(v.id)),
      'visible_shops',(select count(*) from public.restaurants r where r.vertical_id=v.id and r.is_active),
      'shops',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'name',r.name,'status',r.onboarding_status,'visible',r.is_active,
          'signed_off',private.pharmacy_signed_off(r.id)) order by r.name,r.id)
        from public.restaurants r where r.vertical_id=v.id and not exists(select from private.sample_shops s where s.restaurant_id=r.id)),'[]'::jsonb)
    ) order by v.id) from public.verticals v where v.id in ('grocery','pharmacy'));
end $$;

-- The launch checklist of one shop: can its people be told about an order, can a
-- rider reach it and the customers, and who hands orders to riders. It only reads.
-- It counts people and names nobody. It blocks nothing: the approval rules do.
create function public.admin_launch_checklist(p_restaurant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  venue public.restaurants; radius integer; reach integer; mode text;
  owners jsonb; riders jsonb; areas jsonb; dispatch jsonb; pin boolean; inside boolean; todo text[]:='{}';
begin
  perform public.require_partner_admin();
  select * into venue from public.restaurants where id=p_restaurant_id;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  select coalesce((select (value#>>'{}')::integer from public.platform_settings where key='max_delivery_radius_m'),8000),
    coalesce((select (value#>>'{}')::integer from public.platform_settings where key='dispatch_radius_m'),5000),
    coalesce((select value#>>'{}' from public.platform_settings where key='dispatch_mode'),'manual') into radius,reach,mode;

  -- Only a phone signed in to the right app is told about an order (242).
  select jsonb_build_object('logins',count(*),'with_alerts',count(*) filter (where exists(
      select from public.push_tokens t where t.user_id=s.profile_id and t.app_surface='restaurant'))) into owners
    from public.merchant_staff s where s.restaurant_id=venue.id and private.partner_login(s.profile_id,array['merchant_staff']);
  select jsonb_build_object('approved',count(*),'with_alerts',count(*) filter (where exists(
      select from public.push_tokens t where t.user_id=d.profile_id and t.app_surface='driver')),
      'near_and_free',(select count(*) from public.nearest_drivers(venue.geo,reach,1000))) into riders
    from public.drivers d where d.is_active and d.is_verified and private.driver_can_work(d.profile_id);

  pin:=venue.geo is not null;
  inside:=pin and public.is_within_service_area(public.st_y(venue.geo::public.geometry),public.st_x(venue.geo::public.geometry));
  -- Measured to the middle of each area, so its edges can differ.
  select coalesce(jsonb_agg(jsonb_build_object('area',z.id,'in_reach',pin and z.centroid is not null and public.st_distance(venue.geo,z.centroid)<=radius,
      'fee',not z.id::text=any(private.service_fee_gaps(venue.vertical_id)),'dispatch',coalesce(z.dispatch_mode,mode)) order by z.id::text),'[]'::jsonb)
    into areas from public.zones z where z.is_active;
  select jsonb_build_object('automatic_areas',count(*) filter (where a->>'dispatch'='auto'),'staffed_areas',count(*) filter (where a->>'dispatch'<>'auto'),
      'staff',(select count(*) from public.users u where private.partner_login(u.id,array['admin','dispatcher'])),
      'automatic_running',exists(select from cron.job where jobname='sharmeats-dispatch-sweep' and active))
    into dispatch from jsonb_array_elements(areas) a;

  if (owners->>'with_alerts')::integer=0 then todo:=todo||'SHOP_ALERTS'::text; end if;
  if (riders->>'approved')::integer=0 then todo:=todo||'RIDER_APPROVED'::text;
  elsif (riders->>'with_alerts')::integer=0 then todo:=todo||'RIDER_ALERTS'::text; end if;
  if (riders->>'near_and_free')::integer=0 then todo:=todo||'RIDER_NEAR'::text; end if;
  if not pin then todo:=todo||'PICKUP_PIN'::text; elsif not inside then todo:=todo||'PICKUP_OUTSIDE'::text; end if;
  if not exists(select from jsonb_array_elements(areas) a where (a->>'in_reach')::boolean) then todo:=todo||'NO_AREA_IN_REACH'::text; end if;
  if exists(select from jsonb_array_elements(areas) a where not (a->>'fee')::boolean) then todo:=todo||'AREA_FEES'::text; end if;
  if (dispatch->>'staffed_areas')::integer>0 and (dispatch->>'staff')::integer=0 then todo:=todo||'DISPATCH_STAFF'::text; end if;
  if (dispatch->>'automatic_areas')::integer>0 and not (dispatch->>'automatic_running')::boolean then todo:=todo||'DISPATCH_AUTOMATIC'::text; end if;
  return jsonb_build_object('stage',public.vertical_effective_stage(venue.vertical_id),'visible',venue.is_active,'open',venue.is_open,
    'shop_alerts',owners,'riders',riders,'pickup',jsonb_build_object('pin',pin,'inside',inside),'radius_m',radius,
    'areas',areas,'dispatch',dispatch,'todo',to_jsonb(todo));
end $$;

revoke all on function public.admin_launch_checklist(uuid),public.admin_shop_products(uuid),public.admin_review_products(uuid,jsonb,text),
  public.admin_sign_off_pharmacy(uuid,text),public.admin_withdraw_pharmacy_sign_off(uuid,text) from public,anon;
grant execute on function public.admin_launch_checklist(uuid),public.admin_shop_products(uuid),public.admin_review_products(uuid,jsonb,text),
  public.admin_sign_off_pharmacy(uuid,text),public.admin_withdraw_pharmacy_sign_off(uuid,text) to authenticated;
revoke all on function public.admin_decide_service_papers(text,text[]),public.admin_service_readiness(),
  public.admin_onboard_shop_on_the_spot(text,uuid,text,text,text,text,text,double precision,double precision,text,text,text,text,text,text)
  from public,anon;
grant execute on function public.admin_decide_service_papers(text,text[]),public.admin_service_readiness(),
  public.admin_onboard_shop_on_the_spot(text,uuid,text,text,text,text,text,double precision,double precision,text,text,text,text,text,text)
  to authenticated;

notify pgrst,'reload schema';
