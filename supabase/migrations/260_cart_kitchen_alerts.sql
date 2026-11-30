-- NULL distinguishes legacy/unknown allergies from a reviewed empty selection.
alter table public.customer_carts add column aggregate_allergens public.allergy_key_type[];
comment on column public.customer_carts.aggregate_allergens is
  'Order-wide kitchen alerts for this basket. NULL requires review after remote restore. An empty array means no order-wide alerts selected.';

-- Reuse the installed writer, including 237's modifier-quantity checks and
-- atomic version comparison. Both generations of client use one lock/row.
alter function public.upsert_my_cart(uuid,jsonb,text,bigint) set schema private;
revoke all on function private.upsert_my_cart(uuid,jsonb,text,bigint) from public, anon, authenticated;

create function public.upsert_my_cart_with_allergens(
  p_restaurant_id uuid, p_items jsonb, p_kitchen_notes text,
  p_expected_version bigint, p_aggregate_allergens public.allergy_key_type[]
) returns table(version bigint, updated_at timestamptz, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  buyer uuid := auth.uid();
  saved record;
  alerts public.allergy_key_type[];
begin
  if buyer is null then raise exception 'AUTH_REQUIRED' using errcode='23514'; end if;
  if p_aggregate_allergens is not null then
    if cardinality(p_aggregate_allergens)>8 or array_ndims(p_aggregate_allergens)>1 then
      raise exception 'INVALID_CART' using errcode='23514';
    end if;
    if array_position(p_aggregate_allergens,null) is not null then
      raise exception 'INVALID_CART' using errcode='23514';
    end if;
    alerts := array(select distinct a from unnest(p_aggregate_allergens) a order by a);
  end if;
  select * into strict saved from private.upsert_my_cart(p_restaurant_id,p_items,p_kitchen_notes,p_expected_version);
  -- A device editing an already deleted cart must not recreate its old basket.
  if saved.version=1 and p_expected_version<>0 then
    raise exception 'CART_VERSION_CONFLICT' using errcode='23514';
  end if;
  if jsonb_array_length(p_items)=0 then alerts := null; end if;
  update public.customer_carts c set aggregate_allergens=alerts
    where c.user_id=buyer and c.version=saved.version and c.aggregate_allergens is distinct from alerts;
  return query select saved.version, saved.updated_at, saved.expires_at;
end $$;

-- An old client cannot attest to the allergy selection for the basket it
-- writes. Retire the previous basket's alerts even at the same restaurant.
create function public.upsert_my_cart(
  p_restaurant_id uuid, p_items jsonb, p_kitchen_notes text, p_expected_version bigint
) returns table(version bigint, updated_at timestamptz, expires_at timestamptz)
language sql set search_path = '' as $$
  select * from public.upsert_my_cart_with_allergens(p_restaurant_id,p_items,p_kitchen_notes,p_expected_version,null)
$$;

revoke all on function public.upsert_my_cart_with_allergens(uuid,jsonb,text,bigint,public.allergy_key_type[]),
  public.upsert_my_cart(uuid,jsonb,text,bigint) from public, anon;
grant execute on function public.upsert_my_cart_with_allergens(uuid,jsonb,text,bigint,public.allergy_key_type[]),
  public.upsert_my_cart(uuid,jsonb,text,bigint) to authenticated;
