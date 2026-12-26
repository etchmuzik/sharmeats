\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;
\ir 229_order_customization_fixture.sql
\ir ../migrations/229_order_customization_and_checkout.sql
\ir ../migrations/234_order_choice_consent.sql

create schema extensions;
create extension pgcrypto with schema extensions;
create table public.promo_codes (
  id uuid primary key default gen_random_uuid(), code text not null unique, kind text not null, value int not null,
  min_subtotal_egp int, max_discount_egp int, valid_from timestamptz, valid_to timestamptz,
  max_uses int, per_user_limit int, is_active boolean default true, owner_user_id uuid
);
create table public.promo_redemptions (
  id uuid primary key default gen_random_uuid(), promo_id uuid references promo_codes(id),
  user_id uuid, order_id uuid unique, code text, discount_egp int, released_at timestamptz
);
\ir ../migrations/026_referrals.sql
\ir ../migrations/302_referral_retry_after_failed_order.sql

do $test$
declare
  v_venue uuid := gen_random_uuid();
  v_buyer uuid := gen_random_uuid();
  v_other_buyer uuid := gen_random_uuid();
  v_owner uuid := gen_random_uuid();
  v_other_owner uuid := gen_random_uuid();
  v_addr uuid := gen_random_uuid();
  v_addr_other uuid := gen_random_uuid();
  v_item uuid := gen_random_uuid();
  v_cart jsonb;
  v_first uuid;
  v_second uuid;
  v_final uuid;
  v_original_referral uuid;
  v_retry_key uuid := gen_random_uuid();
  v_reward text;
  v_quote record;
begin
  insert into users(id, referral_code) values
    (v_buyer, null), (v_other_buyer, null), (v_owner, 'SHARM-FRIEND'), (v_other_owner, 'SHARM-OTHER');
  insert into restaurants(id, name, min_order_egp) values (v_venue, 'Synthetic referral kitchen', 0);
  insert into menu_items(id, restaurant_id, name, price_egp) values (v_item, v_venue, 'Meal', 150);
  insert into addresses values (v_addr, v_buyer, point(34,27), 'Test only'),
    (v_addr_other, v_other_buyer, point(34,27), 'Test only');
  insert into promo_codes(code, kind, value, per_user_limit) values ('REGULAR', 'fixed', 10, 1);
  v_cart := jsonb_build_array(jsonb_build_object('item_id', v_item, 'quantity', 1, 'modifier_option_ids', '[]'::jsonb));

  perform set_config('test.customer', v_buyer::text, true);
  assert validate_promo('SHARM-FRIEND',149) = 0;
  assert validate_promo(' sharm-friend ',150) = 50;
  assert validate_promo('REGULAR',150) = 10;
  select * into v_quote from quote_checkout(v_venue, v_addr, 150, 0, 'sharm-friend');
  assert v_quote.discount_egp = 50 and v_quote.total_egp = 120;
  select id into v_first from place_order(v_venue, v_addr, v_cart, 'cash_on_delivery',
    p_promo_code => 'sharm-friend', p_expected_total_egp => 120);
  -- Real RPC requests commit separately, dropping the writer's temp table.
  drop table pg_temp._lines;
  select id into v_original_referral from referrals where order_id = v_first;
  assert v_original_referral is not null;
  assert validate_promo('SHARM-FRIEND',150) = 0 and validate_promo('SHARM-OTHER',150) = 0;

  -- A stale discounted write must fail atomically even if it reaches the trigger.
  begin
    insert into orders(user_id, promo_code, discount_egp, status, payment_method, payment_method_kind) values(v_buyer, 'SHARM-FRIEND', 50, 'placed', 'cash_on_delivery', 'cash');
    raise exception 'competing referral order unexpectedly inserted';
  exception when check_violation then if sqlerrm <> 'ORDER_PRICE_CHANGED' then raise; end if;
  end;
  begin
    perform place_order(v_venue, v_addr, v_cart, 'cash_on_delivery',
      p_promo_code => 'SHARM-FRIEND', p_expected_total_egp => 120);
    raise exception 'stale discounted quote unexpectedly accepted';
  exception when check_violation then if sqlerrm <> 'ORDER_PRICE_CHANGED' then raise; end if;
  end;
  assert (select count(*)=1 from orders where user_id=v_buyer);

  update orders set status='rejected' where id=v_first;
  assert not exists (select from promo_codes where owner_user_id=v_owner);
  assert validate_promo('SHARM-FRIEND',150) = 50 and validate_promo('SHARM-OTHER',150) = 0;
  begin
    perform place_order(v_venue, v_addr, v_cart, 'cash_on_delivery',
      p_promo_code => 'SHARM-OTHER', p_expected_total_egp => 120);
    raise exception 'switching attribution unexpectedly accepted';
  exception when check_violation then if sqlerrm <> 'ORDER_PRICE_CHANGED' then raise; end if;
  end;
  select id into v_second from place_order(v_venue, v_addr, v_cart, 'cash_on_delivery',
    p_promo_code => 'SHARM-FRIEND', p_expected_total_egp => 120);
  drop table pg_temp._lines;
  update orders set status='cancelled' where id=v_second;
  assert validate_promo('SHARM-FRIEND',150) = 50 and validate_promo('SHARM-OTHER',150) = 0;
  assert not exists(select from promo_codes where owner_user_id=v_owner);
  select id into v_final from place_order(v_venue, v_addr, v_cart, 'cash_on_delivery',
    p_promo_code => 'SHARM-FRIEND', p_idempotency_key=>v_retry_key, p_expected_total_egp => 120);
  drop table pg_temp._lines;
  assert (select id=v_final from place_order(v_venue, v_addr, v_cart, 'cash_on_delivery',
    p_promo_code=>'SHARM-FRIEND', p_idempotency_key=>v_retry_key, p_expected_total_egp=>120));
  assert (select count(*)=3 from orders where user_id=v_buyer);
  assert (select order_id=v_final and referrer_id=v_owner and reward_status='pending'
    and friend_discount_egp=50 from referrals where id=v_original_referral);
  assert (select promo_code='SHARM-FRIEND' and discount_egp=50 from orders where id=v_first);
  assert (select promo_code='SHARM-FRIEND' and discount_egp=50 from orders where id=v_second);

  -- Privileged fixture update simulates a replay; the older orders are no longer
  -- linked and must not produce a reward.
  update orders set status='delivered' where id in (v_first,v_second);
  assert not exists(select from promo_codes where owner_user_id=v_owner);
  update orders set status='delivered' where id=v_final;
  update orders set status='delivered' where id=v_final;
  select reward_code into v_reward from referrals where id=v_original_referral and reward_status='rewarded';
  assert v_reward like 'REF-%';
  assert (select count(*)=1 from promo_codes where owner_user_id=v_owner);
  assert (select value=50 and per_user_limit=1 from promo_codes where code=v_reward);
  assert validate_promo(v_reward,150)=0 and validate_promo('SHARM-FRIEND',150)=0;
  perform set_config('test.customer', v_owner::text, true);
  assert validate_promo(v_reward,150)=50 and validate_promo('SHARM-FRIEND',150)=0;

  -- A replay before the failed order has been reassigned cannot pay either.
  perform set_config('test.customer', v_other_buyer::text, true);
  select id into v_first from place_order(v_venue, v_addr_other, v_cart, 'cash_on_delivery',
    p_promo_code=>'SHARM-OTHER', p_expected_total_egp=>120);
  update orders set status='cancelled' where id=v_first;
  update orders set status='delivered' where id=v_first;
  assert not exists(select from promo_codes where owner_user_id=v_other_owner);
  assert not has_function_privilege('authenticated','public.link_referral_on_order()', 'EXECUTE');
  assert not has_function_privilege('anon','public.reward_referrer_on_delivery()', 'EXECUTE');
end;
$test$;
rollback;
