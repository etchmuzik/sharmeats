-- Preserve a customer's original referral attribution and retry its discount
-- when the linked order is cancelled/rejected before delivery. Order rows keep
-- their original status, code and amount; there is no rewrite or reward backfill.
-- Checkout already holds the per-customer xact lock (229); the unique referral
-- constraint and guarded upsert also refuse a competing already-discounted write.

-- Same checkout quote/RPC as 205, with only the friend-code eligibility changed.
create or replace function public.validate_promo(p_code text, p_subtotal integer)
returns integer
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_user uuid := auth.uid(); v_promo public.promo_codes; v_uses int; v_discount int;
  v_ref_owner uuid; v_friend int; v_min_sub int;
begin
  if p_code is null or btrim(p_code) = '' then return 0; end if;
  select id into v_ref_owner from public.users where upper(referral_code) = upper(btrim(p_code));
  if found then
    if v_user is null then return 0; end if;
    if v_ref_owner = v_user then return 0; end if;
    if public.has_completed_order(v_user) then return 0; end if;
    if exists (
      select 1 from public.referrals r
       where r.referred_id = v_user
         and not (
           r.referrer_id = v_ref_owner
           and upper(r.code) = upper(btrim(p_code))
           and r.reward_status = 'pending' and r.reward_code is null and r.rewarded_at is null
           and exists (select 1 from public.orders previous
                        where previous.id = r.order_id and previous.user_id = r.referred_id
                          and previous.status in ('cancelled', 'rejected'))
         )
    ) then return 0; end if;
    select coalesce((value #>> '{}')::int, 50) into v_friend from public.platform_settings where key = 'referral_friend_discount_egp';
    select coalesce((value #>> '{}')::int, 150) into v_min_sub from public.platform_settings where key = 'referral_min_subtotal_egp';
    if coalesce(p_subtotal,0) < coalesce(v_min_sub,150) then return 0; end if;
    return greatest(0, least(coalesce(v_friend,50), coalesce(p_subtotal,0)));
  end if;
  select * into v_promo from public.promo_codes where upper(code) = upper(btrim(p_code)) and is_active;
  if not found then return 0; end if;
  -- [058] owner-bound minted reward code: only its owner may redeem it.
  if v_promo.owner_user_id is not null and v_promo.owner_user_id <> coalesce(v_user, '00000000-0000-0000-0000-000000000000'::uuid) then
    return 0;
  end if;
  if v_promo.valid_from is not null and now() < v_promo.valid_from then return 0; end if;
  if v_promo.valid_to is not null and now() > v_promo.valid_to then return 0; end if;
  if v_promo.min_subtotal_egp is not null and coalesce(p_subtotal,0) < v_promo.min_subtotal_egp then return 0; end if;
  if v_promo.max_uses is not null then
    -- [205] max_uses counts ALL redemptions incl. released — a cancelled order
    -- still consumes one global slot (see mig 205 header).
    select count(*) into v_uses from public.promo_redemptions where promo_id = v_promo.id;
    if v_uses >= v_promo.max_uses then return 0; end if;
  end if;
  if v_promo.per_user_limit is not null and v_user is not null then
    -- [205] released redemptions do NOT count against per_user_limit, so a
    -- cancelled order re-opens the owner's one-time code.
    select count(*) into v_uses from public.promo_redemptions
     where promo_id = v_promo.id and user_id = v_user and released_at is null;
    if v_uses >= v_promo.per_user_limit then return 0; end if;
  end if;
  if v_promo.kind = 'percent' then v_discount := (coalesce(p_subtotal,0) * v_promo.value) / 100;
  else v_discount := v_promo.value; end if;
  if v_promo.max_discount_egp is not null then v_discount := least(v_discount, v_promo.max_discount_egp); end if;
  return greatest(0, least(v_discount, coalesce(p_subtotal,0)));
end;
$$;

revoke all on function public.validate_promo(text, integer) from public, anon;
grant execute on function public.validate_promo(text, integer) to anon, authenticated;

create or replace function public.link_referral_on_order()
returns trigger
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
begin
  if new.promo_code is null or coalesce(new.discount_egp, 0) <= 0 then return new; end if;

  select id into v_owner from public.users
   where upper(referral_code) = upper(btrim(new.promo_code));
  if v_owner is null then return new; end if; -- an ordinary promo, not a friend code

  if new.user_id is null or v_owner = new.user_id or public.has_completed_order(new.user_id) then
    raise exception 'ORDER_PRICE_CHANGED' using errcode = 'check_violation';
  end if;

  insert into public.referrals as r (referrer_id, referred_id, code, order_id, friend_discount_egp)
  values (v_owner, new.user_id, upper(btrim(new.promo_code)), new.id, new.discount_egp)
  on conflict (referred_id) do update
    set order_id = excluded.order_id, friend_discount_egp = excluded.friend_discount_egp
    where r.referrer_id = excluded.referrer_id and upper(r.code) = excluded.code
      and r.reward_status = 'pending' and r.reward_code is null and r.rewarded_at is null
      and exists (select 1 from public.orders previous
                   where previous.id = r.order_id and previous.user_id = r.referred_id
                     and previous.status in ('cancelled', 'rejected'));

  -- Never commit a discounted order that failed to acquire the referral. The
  -- existing checkout price-change UX prompts for a fresh quote.
  if not found then raise exception 'ORDER_PRICE_CHANGED' using errcode = 'check_violation'; end if;
  return new;
end;
$$;
revoke all on function public.link_referral_on_order() from public, anon, authenticated;

-- Keep the latest reward body (137), guarding against replay of a failed order.
create or replace function public.reward_referrer_on_delivery()
returns trigger
language plpgsql
security definer set search_path to 'public','pg_temp'
as $function$
declare
  v_ref public.referrals; v_reward int; v_code text;
begin
  -- A terminally failed order never earns an award, even if replayed
  -- through a privileged status writer before a retry has been placed.
  if new.status <> 'delivered' or old.status in ('delivered', 'cancelled', 'rejected')
    then return new; end if;
  select * into v_ref from public.referrals where order_id = new.id and reward_status = 'pending' for update;
  if not found then return new; end if;
  select coalesce((value #>> '{}')::int, 50) into v_reward from public.platform_settings where key = 'referral_referrer_reward_egp';
  v_code := 'REF-' || upper(encode(extensions.gen_random_bytes(16), 'hex'));
  -- [058] bind the reward code to the referrer.
  insert into public.promo_codes (code, kind, value, per_user_limit, is_active, owner_user_id)
  values (upper(v_code), 'fixed', greatest(1, coalesce(v_reward,50)), 1, true, v_ref.referrer_id);
  update public.referrals set reward_status = 'rewarded', reward_code = upper(v_code), rewarded_at = now() where id = v_ref.id;
  declare v_base text;
  begin
    select value #>> '{}' into v_base from public.platform_settings where key = 'functions_base_url';
    if v_base is not null and v_base <> '' then
      -- [137] No orderId: new.id is the REFERRED FRIEND'S order, which the
      -- referrer cannot open (RLS) -- tapping the reward push used to land on a
      -- blank order screen. The reward code lives on /rewards.
      perform net.http_post(
        url := v_base || '/expo-push',
        body := jsonb_build_object(
                  'event','referral_rewarded',
                  'route','/rewards',
                  'recipientUserIds', jsonb_build_array(v_ref.referrer_id::text)),
        headers := public.push_headers());  -- [081] was hardcoded; restore secret
    end if;
  exception when others then null;
  end;
  return new;
exception when others then return new;
end;
$function$;
revoke all on function public.reward_referrer_on_delivery() from public, anon, authenticated;
