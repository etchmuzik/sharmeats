-- Disposable local Supabase only. After scripts/staging-local-up.sh, run
-- PGPASSWORD=postgres psql -X -h 127.0.0.1 -p 54322 -U postgres -d postgres -f supabase/tests/money_path_assertions.sql
--
-- The eight scenarios use public order, credit, settlement and refund RPCs.
-- Fixture-only writes model identities, historic card payment methods, provider
-- attempts and refund requests, reporting dates and a snapshot repair incident.
-- No provider, file upload, message or payment leaves this transaction.
-- The launch guard must reject new card sales throughout normal checkout.
--
-- I1  Total = subtotal + delivery + tax + service + small order + tip - discount.
-- I2  Capture/refund matches the payment attempt, refund or COD ledger record.
-- I3  For a platform delivery, the merchant earns food sales less commission.
--     Driver earnings are independent of COD held in custody (migration 297).
-- I4  Driver cash = opening + collections - hand-ins - refunds + adjustments.

\set ON_ERROR_STOP on
begin;
set local timezone = 'Africa/Cairo';
do $$
begin
  if to_regclass('private.local_staging_migrations') is null
     or not exists (select from public.restaurants where slug='fixture-restaurant'
       and id='e2e00000-0000-4000-8000-000000000010')
     or exists (select from public.platform_settings where key='functions_base_url'
       and nullif(value #>> '{}','') is not null)
     or not exists (select from pg_trigger where tgrelid='public.orders'::regclass
       and tgname='orders_reject_non_cod_payment_trg' and tgenabled='O') then
    raise exception 'FAIL: requires disposable local staging with notifications off and COD guard enabled';
  end if;
end $$;

create temp table pack(step text, result text) on commit drop;

-- ---------------------------------------------------------------------------
-- 0. Drift guard: the pack refuses to "pass" against a database missing the
--    functions it exists to prove. (A missing RPC failing at first call would
--    also stop the run, but a named check reports the ACTUAL problem.)
-- ---------------------------------------------------------------------------
do $$
declare fn text;
begin
  foreach fn in array array['place_order','advance_order_status','assign_driver',
    'driver_respond','mark_cod_collected','redeem_credit','admin_issue_credit',
    'record_cash_entry_once','generate_settlements','generate_driver_settlements',
    'settle_paymob_payment','finalize_full_card_refund','my_cash_balance',
    'payment_reconciliation_report'] loop
    if not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'public' and p.proname = fn) then
      raise exception 'FAIL: required function public.% is absent — this database drifted from the repo (the mig-121 incident shape); run scripts/check-db-drift.sh', fn;
    end if;
  end loop;
end $$;
insert into pack values ('00_no_drift','PASS');

-- ---------------------------------------------------------------------------
-- Impersonation + fixtures
-- ---------------------------------------------------------------------------
create or replace function pg_temp.as_user(p_uid uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_uid, 'role', 'authenticated',
      'aal', case when exists(select from auth.mfa_factors where user_id=p_uid and status='verified')
        then 'aal2' else 'aal1' end)::text, true);
end $$;

create or replace function pg_temp.as_service() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('role', 'service_role')::text, true);
end $$;

create or replace function pg_temp.mk_user(p_role text, p_name text) returns uuid
language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
    email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    v || '@pack.test', 'x', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);
  -- The auth trigger created the profile. The repeated checkouts belong to
  -- returning customers, independently of the first-day COD order limit.
  update public.users set role = p_role::app_role, display_name = p_name,
    created_at = now() - interval '7 days' where id=v;
  if not found then raise exception 'FAIL: missing profile for %', p_role; end if;
  return v;
end $$;

\ir fixture_driver_documents.sql
create temp table fx (k text primary key, v uuid);

do $$
declare
  v_rest uuid; v_cust uuid; v_cust2 uuid; v_drvuser uuid; v_drv uuid;
  v_staffuser uuid; v_admin uuid; v_disp uuid; v_addr uuid; v_sec uuid; v_item uuid;
begin
  select id into strict v_rest from public.restaurants where slug = 'fixture-restaurant';
  update public.zones set dispatch_mode='manual' where id='naama';
  -- Allow the request to reach the server's COD-only persistence guard.
  update public.restaurants set accepts_card=true where id=v_rest;

  v_cust  := pg_temp.mk_user('customer', 'Pack Customer');
  v_cust2 := pg_temp.mk_user('customer', 'Pack Customer 2');
  v_admin := pg_temp.mk_user('admin', 'Pack Admin');
  v_disp  := pg_temp.mk_user('dispatcher', 'Pack Dispatcher');
  insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at)
    values(gen_random_uuid(),v_admin,'totp','verified',now(),now()),
          (gen_random_uuid(),v_disp,'totp','verified',now(),now());
  insert into private.platform_operator_capabilities(user_id,capability,granted_by,reason)
    values(v_disp,'dispatch_orders',v_admin,'Rollback-only finance test');
  v_staffuser := pg_temp.mk_user('merchant_staff', 'Pack Staff');
  insert into public.merchant_staff (restaurant_id, profile_id, staff_role) values (v_rest, v_staffuser, 'manager');
  v_drvuser := pg_temp.mk_user('driver', 'Pack Driver');
  insert into public.drivers (profile_id, name, is_active, is_verified, status)
  values (v_drvuser, 'Pack Driver', true, true, 'offline') returning id into v_drv;
  perform pg_temp.as_user(v_drvuser);
  begin
    perform public.driver_ping(34.3305,27.9107,'online');
    raise exception 'FAIL: missing driver documents did not prevent going online';
  exception when check_violation then
    if sqlerrm <> 'DRIVER_NOT_ELIGIBLE' then raise; end if;
  end;
  perform set_config('request.jwt.claims', null, true);
  perform pg_temp.driver_documents(v_drvuser, v_admin);
  perform pg_temp.as_user(v_drvuser);
  perform public.driver_ping(34.3305,27.9107,'online');
  perform set_config('request.jwt.claims', null, true);

  insert into public.menu_sections (restaurant_id, name) values (v_rest, 'Pack') returning id into v_sec;
  insert into public.menu_items (restaurant_id, section_id, name, price_egp, is_available)
  values (v_rest, v_sec, 'Pack Meal', 100, true) returning id into v_item;

  insert into public.addresses(user_id, kind, label, street_text, building, geo)
  values(v_cust, 'street', 'Finance test', 'Test street', '1', st_point(34.331,27.9105,4326))
  returning id into v_addr;
  insert into public.addresses(user_id, kind, label, street_text, building, geo)
  values(v_cust2, 'street', 'Second buyer', 'Test street', '2', st_point(34.331,27.9105,4326));

  insert into fx values ('rest', v_rest), ('cust', v_cust), ('cust2', v_cust2),
    ('admin', v_admin), ('disp', v_disp), ('staff', v_staffuser),
    ('drvuser', v_drvuser), ('drv', v_drv), ('addr', v_addr), ('item', v_item);
end $$;
insert into pack values ('01_fixtures','PASS');

-- ---------------------------------------------------------------------------
-- Shared helpers: place an order as the customer; walk it to delivered; assert
-- identity I1 on any order.
-- ---------------------------------------------------------------------------
create or replace function pg_temp.place(p_pm text, p_tip int default 0,
  p_promo text default null) returns uuid
language plpgsql as $$
declare v_ord uuid;
begin
  -- place_order builds `_lines` ON COMMIT DROP. In prod each call is its own
  -- transaction, so it never survives; this pack is ONE transaction, so the
  -- second placement would collide. Clearing it between calls changes nothing
  -- about what is being proven.
  drop table if exists pg_temp._lines;
  perform pg_temp.as_user((select v from fx where k = 'cust'));
  select id into strict v_ord from public.place_order(
    p_restaurant_id => (select v from fx where k = 'rest'),
    p_address_id    => (select v from fx where k = 'addr'),
    p_cart          => jsonb_build_array(jsonb_build_object(
                         'item_id', (select v from fx where k = 'item'), 'quantity', 2)),
    p_payment_method => p_pm,
    p_tip            => p_tip,
    p_promo_code     => p_promo);
  perform set_config('request.jwt.claims', null, true);
  return v_ord;
end $$;

create or replace function pg_temp.advance(p_ord uuid, p_to text, p_actor text)
returns void language plpgsql as $$
begin
  perform pg_temp.as_user((select v from fx where k = p_actor));
  perform public.advance_order_status(p_ord, p_to::order_status_type);
  perform set_config('request.jwt.claims', null, true);
end $$;

-- Merchant accepts through ready, dispatcher assigns, driver accepts + delivers.
create or replace function pg_temp.deliver(p_ord uuid) returns void
language plpgsql as $$
declare v_assign uuid;
begin
  perform pg_temp.advance(p_ord, 'accepted', 'staff');
  perform pg_temp.advance(p_ord, 'preparing', 'staff');
  perform pg_temp.advance(p_ord, 'ready', 'staff');

  perform pg_temp.as_user((select v from fx where k = 'disp'));
  perform public.assign_driver(p_ord, (select v from fx where k = 'drv'));
  perform set_config('request.jwt.claims', null, true);

  select id into strict v_assign from public.order_assignments
   where order_id = p_ord and status = 'offered' and driver_id=(select v from fx where k='drv');
  perform pg_temp.as_user((select v from fx where k = 'drvuser'));
  perform public.driver_respond(v_assign, true);
  perform set_config('request.jwt.claims', null, true);

  perform pg_temp.advance(p_ord, 'picked_up', 'drvuser');
  perform pg_temp.advance(p_ord, 'out_for_delivery', 'drvuser');
  perform pg_temp.advance(p_ord, 'delivered', 'drvuser');
end $$;

-- I1: total composition, recomputed from the row.
create or replace function pg_temp.assert_i1(p_ord uuid) returns void
language plpgsql as $$
declare o public.orders;
begin
  select * into strict o from public.orders where id = p_ord;
  if o.total_egp is distinct from greatest(0, o.subtotal_egp + o.delivery_fee_egp + o.tax_egp
       + o.service_fee_egp + o.small_order_fee_egp + o.tip_egp - o.discount_egp) then
    raise exception 'FAIL: I1 broken on %: total % <> % + % + % + % + % + % - %',
      p_ord, o.total_egp, o.subtotal_egp, o.delivery_fee_egp, o.tax_egp,
      o.service_fee_egp, o.small_order_fee_egp, o.tip_egp, o.discount_egp;
  end if;
end $$;

-- ===========================================================================
-- SCENARIO 1 — COD full lifecycle: place, accept, assign, collect exact, deliver
-- ===========================================================================
do $$
declare v_ord uuid; v_total int; v_bal_before int; v_bal_after int;
begin
  v_ord := pg_temp.place('cash_on_delivery', 10);
  perform pg_temp.assert_i1(v_ord);
  select total_egp into v_total from public.orders where id = v_ord;

  insert into fx values ('cod',v_ord);
  perform pg_temp.deliver(v_ord);

  -- Wrong amount refused BEFORE the right one lands (collect EXACT amount).
  perform pg_temp.as_user((select v from fx where k = 'drvuser'));
  begin
    perform public.mark_cod_collected(v_ord, v_total - 1);
    raise exception 'FAIL: COD accepted a wrong amount';
  exception when check_violation then
    if sqlerrm <> 'COD_AMOUNT_MISMATCH' then raise; end if;
  end;

  select coalesce(sum(delta_egp), 0) into v_bal_before
    from public.driver_cash_ledger where driver_id = (select v from fx where k = 'drv');
  perform public.mark_cod_collected(v_ord, v_total);
  perform set_config('request.jwt.claims', null, true);

  -- I2 (COD): captured = the cod_collected ledger row, exactly once, exact total.
  if (select count(*) from public.driver_cash_ledger
       where ref_order_id = v_ord and reason = 'cod_collected') <> 1 then
    raise exception 'FAIL: I2 COD — expected exactly one collection ledger row'; end if;
  if (select delta_egp from public.driver_cash_ledger
       where ref_order_id = v_ord and reason = 'cod_collected') <> v_total then
    raise exception 'FAIL: I2 COD — ledger delta <> order total'; end if;
  if (select payment_status from public.orders where id = v_ord) is distinct from 'paid' then
    raise exception 'FAIL: I2 COD — order not marked paid'; end if;

  -- Collection is idempotent: a second call must not double-credit the ledger.
  perform pg_temp.as_user((select v from fx where k = 'drvuser'));
  perform public.mark_cod_collected(v_ord, v_total);
  perform set_config('request.jwt.claims', null, true);
  select coalesce(sum(delta_egp), 0) into v_bal_after
    from public.driver_cash_ledger where driver_id = (select v from fx where k = 'drv');
  if v_bal_after is distinct from v_bal_before + v_total then
    raise exception 'FAIL: repeated COD collection changed the ledger (% -> %)',
      v_bal_before + v_total, v_bal_after; end if;

  -- Scenario 8 seed: the delivered transition snapshotted the money (mig 135).
  if (select count(*) from public.order_financials where order_id = v_ord) <> 1 then
    raise exception 'FAIL: no order_financials snapshot for a delivered order'; end if;
  if exists (select 1 from public.order_financials_failures
              where order_id = v_ord and resolved_at is null) then
    raise exception 'FAIL: delivered order landed in the repair queue'; end if;
end $$;
insert into pack values ('10_cod_lifecycle','PASS');

-- ===========================================================================
-- SCENARIO 2 — COD cancellation before pickup and after acceptance
-- ===========================================================================
do $$
declare v_ord uuid;
begin
  -- Before acceptance: the customer may cancel their own placed order.
  v_ord := pg_temp.place('cash_on_delivery');
  perform pg_temp.advance(v_ord, 'cancelled', 'cust');
  if (select status from public.orders where id = v_ord) is distinct from 'cancelled' then
    raise exception 'FAIL: customer could not cancel a placed order'; end if;
  if (select payment_status from public.orders where id = v_ord) is distinct from 'pending' then
    raise exception 'FAIL: cancellation touched payment_status'; end if;
  if exists (select 1 from public.order_financials where order_id = v_ord) then
    raise exception 'FAIL: a cancelled order entered the financial snapshot'; end if;

  -- After acceptance: the customer may NOT; dispatcher may.
  v_ord := pg_temp.place('cash_on_delivery');
  perform pg_temp.advance(v_ord, 'accepted', 'staff');
  begin
    perform pg_temp.advance(v_ord, 'cancelled', 'cust');
    raise exception 'FAIL: customer cancelled an ACCEPTED order';
  exception when check_violation then
    if sqlerrm <> 'ILLEGAL_TRANSITION: accepted -> cancelled' then raise; end if;
  end;
  perform pg_temp.advance(v_ord, 'cancelled', 'disp');
  if (select status from public.orders where id = v_ord) is distinct from 'cancelled' then
    raise exception 'FAIL: dispatcher could not cancel post-acceptance'; end if;
  if exists (select 1 from public.order_financials where order_id = v_ord) then
    raise exception 'FAIL: post-acceptance cancellation entered the snapshot'; end if;
end $$;
insert into pack values ('20_cod_cancellations','PASS');

-- ===========================================================================
-- SCENARIO 3 — customer credit alone and combined with COD
-- ===========================================================================
do $$
declare v_code text; v_ord uuid; v_bal int;
begin
  perform pg_temp.as_user((select v from fx where k = 'admin'));
  perform public.admin_issue_credit((select v from fx where k = 'cust'), 60, 'goodwill');
  perform set_config('request.jwt.claims', null, true);

  perform pg_temp.as_user((select v from fx where k = 'cust'));
  v_bal := public.my_credit_balance();
  if v_bal is distinct from 60 then raise exception 'FAIL: issued 60, balance %', v_bal; end if;
  v_code := public.redeem_credit(60);
  if public.my_credit_balance() is distinct from 0 then
    raise exception 'FAIL: redeem did not debit the balance'; end if;
  perform set_config('request.jwt.claims', null, true);

  -- A second customer's own address and a valid item ensure that a different
  -- guard (for example ADDRESS_NOT_FOUND) cannot masquerade as credit isolation.
  drop table if exists pg_temp._lines;
  perform pg_temp.as_user((select v from fx where k = 'cust2'));
  select id into strict v_ord from public.place_order(
    p_restaurant_id => (select v from fx where k = 'rest'),
    p_address_id => (select id from public.addresses where user_id=auth.uid()),
    p_cart => jsonb_build_array(jsonb_build_object(
      'item_id', (select v from fx where k = 'item'), 'quantity', 2)),
    p_payment_method => 'cash_on_delivery', p_promo_code => v_code);
  if (select discount_egp from public.orders where id=v_ord) is distinct from 0 then
    raise exception 'FAIL: another customer used the credit code'; end if;
  perform pg_temp.advance(v_ord,'cancelled','cust2');

  -- Credit spends WITH COD (the current contract permits it): the minted code
  -- lands as discount_egp and I1 still balances.
  v_ord := pg_temp.place('cash_on_delivery', 0, v_code);
  perform pg_temp.assert_i1(v_ord);
  if (select discount_egp from public.orders where id = v_ord) is distinct from 60 then
    raise exception 'FAIL: credit code did not become a 60 EGP discount'; end if;

  -- The credit ledger records the redemption exactly once.
  if (select count(*) from public.credit_ledger
       where user_id = (select v from fx where k = 'cust')
         and reason = 'redeem' and delta_egp = -60) <> 1 then
    raise exception 'FAIL: credit ledger missing the redeem row'; end if;
end $$;
insert into pack values ('30_credit_alone_and_with_cod','PASS');

-- Only a synthetic pending order may stand in for a pre-221 card checkout.
-- The table lock, method switch and guard restoration share one transaction.
-- Capture, fulfilment and refunds still exercise the real public RPCs.
create function pg_temp.historical_card(p_tip int default 0) returns uuid
language plpgsql as $$
declare v_ord uuid := pg_temp.place('cash_on_delivery',p_tip);
begin
  alter table public.orders disable trigger orders_reject_non_cod_payment_trg;
  update public.orders set payment_method='card', payment_method_kind='card', payment_label='Card'
    where id=v_ord and user_id=(select v from fx where k='cust')
      and payment_method='cash_on_delivery' and status='placed' and payment_status='pending';
  if not found then raise exception 'FAIL: historical card fixture requires pending COD'; end if;
  alter table public.orders enable trigger orders_reject_non_cod_payment_trg;
  return v_ord;
end $$;

-- ===========================================================================
-- SCENARIO 4 — card: success, decline, abandonment, timeout, delayed webhook,
--              duplicate webhook
-- ===========================================================================
do $$
declare v_ord uuid; v_total int; v_user uuid; r jsonb; v_cnt int;
begin
  v_user := (select v from fx where k = 'cust');

  begin
    perform pg_temp.place('card');
    raise exception 'FAIL: new card checkout succeeded';
  exception when check_violation then
    if sqlerrm <> 'CARD_PAYMENTS_DISABLED' then raise; end if;
  end;

  -- SUCCESS: intention (service-plane) → webhook settles → merchant can accept.
  v_ord := pg_temp.historical_card(15);
  insert into fx values ('card',v_ord);
  perform pg_temp.assert_i1(v_ord);
  select total_egp into v_total from public.orders where id = v_ord;

  -- An unpaid card order cannot advance (CARD_NOT_PAID) — money gates status.
  begin
    perform pg_temp.advance(v_ord, 'accepted', 'staff');
    raise exception 'FAIL: merchant accepted an UNPAID card order';
  exception when check_violation then
    if sqlerrm not like 'CARD_NOT_PAID:%' then raise; end if;
  end;

  insert into public.payment_attempts (order_id, user_id, status, amount_egp,
    integration_id, provider_order_id)
  values (v_ord, v_user, 'ready', v_total, 'INT-PACK', 'PO-PACK-1');

  perform pg_temp.as_service();
  r := public.settle_paymob_payment('PO-PACK-1', 'TXN-PACK-1', v_total * 100, 'INT-PACK');
  if (r->>'transitioned')::bool is not true then
    raise exception 'FAIL: settlement did not transition'; end if;
  -- DUPLICATE WEBHOOK: same txn again = quiet no-op.
  r := public.settle_paymob_payment('PO-PACK-1', 'TXN-PACK-1', v_total * 100, 'INT-PACK');
  if (r->>'transitioned')::bool is not false then
    raise exception 'FAIL: duplicate webhook re-settled the order'; end if;
  perform set_config('request.jwt.claims', null, true);

  -- I2 (card): captured = provider records, both sides.
  if (select paymob_txn_id from public.orders where id = v_ord) is distinct from 'TXN-PACK-1' then
    raise exception 'FAIL: I2 card — order does not carry the settling txn'; end if;
  if (select status from public.payment_attempts where provider_order_id = 'PO-PACK-1') is distinct from 'paid' then
    raise exception 'FAIL: I2 card — attempt not marked paid'; end if;

  perform pg_temp.deliver(v_ord);
  -- Card delivery books driver earnings with zero COD.
  if (select cod_collected from public.driver_earnings where order_id = v_ord) is distinct from 0 then
    raise exception 'FAIL: card order booked COD into driver earnings'; end if;
  if (select total from public.driver_earnings where order_id = v_ord)
     is distinct from (select delivery_fee_egp + tip_egp from public.orders where id = v_ord)
        + coalesce((select bonus_per_delivery_egp from public.driver_loyalty
                     where driver_id = (select v from fx where k = 'drv')), 0) then
    raise exception 'FAIL: I3 — driver earning <> fee + tip + bonus'; end if;

  -- DECLINE: the attempt fails at the provider; the order never pays.
  v_ord := pg_temp.historical_card();
  select total_egp into v_total from public.orders where id = v_ord;
  insert into public.payment_attempts (order_id, user_id, status, amount_egp,
    integration_id, provider_order_id, last_error)
  values (v_ord, v_user, 'failed', v_total, 'INT-PACK', 'PO-PACK-DECL', 'card_declined');
  if (select payment_status from public.orders where id = v_ord) is distinct from 'pending' then
    raise exception 'FAIL: a declined attempt changed the order'; end if;

  -- ABANDONMENT/TIMEOUT: stale pending checkout; the reconciler cancels it.
  -- (Backdating placed_at is fixture time-travel, not money-state mutation.)
  update public.orders set placed_at = now() - interval '45 minutes' where id = v_ord;
  v_cnt := public.reconcile_stale_card_orders();
  if coalesce(v_cnt,0) < 1 then raise exception 'FAIL: reconciler cancelled nothing'; end if;
  if (select payment_status || '/' || status from public.orders where id = v_ord)
     is distinct from 'failed/cancelled' then
    raise exception 'FAIL: stale card order not failed/cancelled'; end if;

  -- A delayed webhook records the simulated capture after local cancellation.
  -- Reconciliation must flag the cancelled order for a refund.
  insert into public.payment_attempts (order_id, user_id, status, amount_egp,
    integration_id, provider_order_id)
  values (v_ord, v_user, 'ready', v_total, 'INT-PACK', 'PO-PACK-LATE');
  perform pg_temp.as_service();
  r := public.settle_paymob_payment('PO-PACK-LATE', 'TXN-PACK-LATE', v_total * 100, 'INT-PACK');
  perform set_config('request.jwt.claims', null, true);
  if (select payment_status from public.orders where id = v_ord) is distinct from 'paid' then
    raise exception 'FAIL: delayed webhook did not record the capture'; end if;
  perform pg_temp.as_user((select v from fx where k = 'admin'));
  if not exists (select 1 from public.payment_reconciliation_report(30)
                  where mismatch_class = 'card_captured_but_cancelled'
                    and order_id = v_ord) then
    raise exception 'FAIL: cancelled-but-captured order not flagged by reconciliation'; end if;
  perform set_config('request.jwt.claims', null, true);
end $$;
insert into pack values ('40_card_rails','PASS');

-- ===========================================================================
-- SCENARIO 5 — full refund, duplicate request, provider retry
-- ===========================================================================
do $$
declare v_ord uuid; v_total int; v_user uuid; v_ref uuid; r jsonb; v_got uuid;
begin
  v_user := (select v from fx where k = 'cust');
  v_ord := pg_temp.historical_card();
  select total_egp into v_total from public.orders where id = v_ord;
  insert into public.payment_attempts (order_id, user_id, status, amount_egp,
    integration_id, provider_order_id)
  values (v_ord, v_user, 'ready', v_total, 'INT-PACK', 'PO-PACK-RF');
  perform pg_temp.as_service();
  r := public.settle_paymob_payment('PO-PACK-RF', 'TXN-PACK-RF', v_total * 100, 'INT-PACK');
  perform set_config('request.jwt.claims', null, true);

  if (r->>'transitioned')::bool is not true then raise exception 'FAIL: refund fixture capture'; end if;
  -- The refund request row, as the paymob-refund edge function writes it.
  insert into public.order_refunds (order_id, amount_egp, reason, status)
  values (v_ord, v_total, 'customer request', 'requested') returning id into v_ref;

  -- DUPLICATE refund request: the partial unique index refuses a second active.
  begin
    insert into public.order_refunds (order_id, amount_egp, reason, status)
    values (v_ord, v_total, 'double click', 'requested');
    raise exception 'FAIL: a second concurrent refund request was accepted';
  exception when unique_violation then null;
  end;

  perform pg_temp.as_service();
  v_got := public.finalize_full_card_refund(v_ref, 'PROV-PACK-RF');
  if v_got is distinct from v_ord then raise exception 'FAIL: wrong refund order'; end if;
  -- PROVIDER RETRY with the same reference: quiet idempotent success.
  v_got := public.finalize_full_card_refund(v_ref, 'PROV-PACK-RF');
  perform set_config('request.jwt.claims', null, true);

  if v_got is distinct from v_ord then raise exception 'FAIL: wrong refund replay order'; end if;
  -- I2 (refund): refunded = the authoritative refund record, exactly once.
  if (select payment_status from public.orders where id = v_ord) is distinct from 'refunded' then
    raise exception 'FAIL: I2 refund — order not refunded'; end if;
  if (select count(*) from public.order_refunds
       where order_id = v_ord and status = 'succeeded') <> 1 then
    raise exception 'FAIL: I2 refund — expected exactly one succeeded refund'; end if;
  if (select sum(amount_egp) from public.order_refunds
       where order_id = v_ord and status = 'succeeded') <> v_total then
    raise exception 'FAIL: I2 refund — refunded <> captured'; end if;
end $$;
insert into pack values ('50_full_refund_family','PASS');

-- ===========================================================================
-- SCENARIOS 6+7 — merchant settlement (card + COD), driver earning, COD ledger,
--                 hand-in and statement
-- ===========================================================================
do $$
declare
  v_rest uuid := (select v from fx where k = 'rest');
  v_drv uuid := (select v from fx where k = 'drv');
  s public.restaurant_settlements; d public.driver_settlements;
  v_week date := private.cairo_sunday(now()) - 7;
  v_request uuid := gen_random_uuid();
  v_balance int;
  agg record;
begin
  -- I4. Check cash outstanding before the shift closes. The app writer takes a
  -- request ID. Retrying the same receipt must not move any additional cash.
  select sum(delta_egp) into v_balance from public.driver_cash_ledger where driver_id=v_drv;
  perform pg_temp.as_user((select v from fx where k='drvuser'));
  if v_balance is null or v_balance <= 0
     or public.my_cash_balance() is distinct from v_balance
     or (select balance_egp from public.driver_cash_balance where driver_id=v_drv) is distinct from v_balance then
    raise exception 'FAIL: I4 driver cash views disagree before hand-in'; end if;
  perform set_config('request.jwt.claims',json_build_object(
    'sub',(select v from fx where k='admin'),'role','authenticated','aal','aal1')::text,true);
  begin
    perform public.record_cash_entry_once(v_request,v_drv,v_balance,'hand_in');
    raise exception 'FAIL: hand-in succeeded without admin MFA';
  exception when check_violation then
    if sqlerrm not like 'MFA_REQUIRED:%' then raise; end if;
  end;
  perform pg_temp.as_user((select v from fx where k='admin'));
  if public.record_cash_entry_once(v_request,v_drv,v_balance,'hand_in') is distinct from 0 then
    raise exception 'FAIL: cash outstanding after full hand-in'; end if;
  if public.record_cash_entry_once(v_request,v_drv,v_balance,'hand_in') is distinct from 0
     or (select count(*) from public.driver_cash_ledger where driver_id=v_drv and reason='hand_in') <> 1 then
    raise exception 'FAIL: repeated receipt changed custody'; end if;

  begin
    perform public.record_cash_entry_once(v_request,v_drv,v_balance+1,'hand_in');
    raise exception 'FAIL: same receipt accepted a different hand-in amount';
  exception when invalid_parameter_value then
    if sqlerrm <> 'CASH_REQUEST_MISMATCH' then raise; end if;
  end;

  -- Incomplete periods must fail even for a verified operator.
  begin
    perform public.generate_settlements(v_week+7,v_week+13);
    raise exception 'FAIL: accepted an incomplete Cairo week';
  exception when invalid_parameter_value then
    if sqlerrm <> 'COMPLETED_CAIRO_WEEK_REQUIRED' then raise; end if;
  end;

  -- Model a completed Sunday–Saturday week on the local ledger. Only reporting
  -- timestamps for our own rows move. Order states and amounts stay untouched.
  update private.settlement_cutover set first_sunday=least(first_sunday,v_week);
  update private.delivery_order_outcomes set occurred_at=v_week + time '12:00'
    where order_id in (select v from fx where k in ('cod','card'));
  update public.driver_cash_ledger set created_at=v_week + case when reason='hand_in'
    then time '13:00' else time '12:00' end where driver_id=v_drv;
  perform public.generate_settlements(v_week,v_week+6);
  perform public.generate_driver_settlements(v_week,v_week+6);
  perform set_config('request.jwt.claims', null, true);

  -- I3. Compare independent RPC results to the two actual financial snapshots.
  -- The platform driver collected the COD sale, so the merchant is due both
  -- food subtotals less commission. No restaurant collected cash directly.
  select * into strict s from public.restaurant_settlements
   where restaurant_id=v_rest and period_start=v_week and period_end=v_week+6;
  select sum(subtotal_egp) filter(where payment_method='cash_on_delivery') as cod,
         sum(subtotal_egp) filter(where payment_method='card') as card,
         sum(floor(subtotal_egp * commission_pct / 100.0)) as comm,
         bool_and(commission_egp = floor(subtotal_egp * commission_pct / 100.0)) as correct
    into agg from public.order_financials
   where restaurant_id=v_rest and order_id in (select v from fx where k in ('cod','card'));
  if agg.correct is not true or agg.card is distinct from 200 or agg.cod is distinct from 200
     or s.accounting_version is distinct from 2 or s.review_required is not false
     or s.order_count <> 2 or s.gross_sales_egp is distinct from agg.cod + agg.card
     or s.cod_sales_egp is distinct from agg.cod or s.driver_cod_sales_egp is distinct from agg.cod
     or s.self_cod_sales_egp is distinct from 0 or s.card_sales_egp is distinct from agg.card
     or s.commission_egp is distinct from agg.comm
     or s.net_payable_egp is distinct from agg.cod + agg.card - agg.comm then
    raise exception 'FAIL: I3 merchant statement disagrees with platform food sales and commission';
  end if;

  -- I3 + I4. Gross wages are paid in full. COD custody is balanced separately.
  select * into strict d from public.driver_settlements
   where driver_id=v_drv and period_start=v_week and period_end=v_week+6;
  select sum(delivery_fee_share + tip + bonus) as gross, sum(cod_collected) as cod
    into agg from public.driver_earnings
   where driver_id=v_drv and order_id in (select v from fx where k in ('cod','card'));
  if d.accounting_version is distinct from 2 or d.review_required is not false or d.delivery_count <> 2
     or d.gross_earnings_egp is distinct from agg.gross or d.net_payable_egp is distinct from agg.gross
     or d.cod_collected_egp is distinct from agg.cod or agg.cod is distinct from v_balance
     or d.opening_cash_egp <> 0 or d.handed_in_egp <> v_balance or d.closing_cash_egp <> 0
     or d.cash_refunded_egp <> 0 or d.cash_adjusted_egp <> 0 then
    raise exception 'FAIL: I3/I4 driver statement disagrees with earnings and custody';
  end if;
  perform pg_temp.as_user((select v from fx where k='drvuser'));
  if not exists(select from public.my_driver_settlements(12) where id=d.id and net_payable_egp=d.net_payable_egp)
     or public.my_cash_balance() is distinct from 0
     or (select balance_egp from public.driver_cash_balance where driver_id=v_drv) is distinct from 0
     or (select sum(delta_egp) from public.driver_cash_ledger where driver_id=v_drv) is distinct from 0 then
    raise exception 'FAIL: I4 driver statement missing or cash remains after hand-in'; end if;
  perform set_config('request.jwt.claims', null, true);
  raise notice 'Completed Cairo week %: merchant due %, driver due %, COD handed in %, closing cash % EGP',
    v_week,s.net_payable_egp,d.net_payable_egp,d.handed_in_egp,d.closing_cash_egp;
end $$;
insert into pack values ('60_settlements_and_cash','PASS');

-- ===========================================================================
-- SCENARIO 8 — financial snapshot / repair queue, tied to the reconciliation
--              surface (mig 181)
-- ===========================================================================
do $$
declare v_ord uuid; v_n int;
begin
  -- Happy path was proven in scenario 1 (snapshot exists, queue empty). Now the
  -- failure path: an open repair item MUST surface through the operator report.
  -- The failure row is injected directly — mig 135's queue is written from an
  -- exception handler, and no public RPC can (or should) produce the failure.
  select v into strict v_ord from fx where k='cod';
  insert into public.order_financials_failures (order_id, sqlstate, message)
  values (v_ord, 'P0001', 'pack: simulated snapshot failure')
  on conflict (order_id) do update set resolved_at = null;

  perform pg_temp.as_user((select v from fx where k = 'admin'));
  select count(*) into v_n from public.payment_reconciliation_report(30)
   where mismatch_class = 'finance_repair_open' and order_id = v_ord;
  perform set_config('request.jwt.claims', null, true);
  if v_n <> 1 then
    raise exception 'FAIL: open repair item invisible to the reconciliation report'; end if;

  -- Repair contract: stamping resolved_at clears it.
  update public.order_financials_failures set resolved_at = now() where order_id = v_ord;
  perform pg_temp.as_user((select v from fx where k = 'admin'));
  select count(*) into v_n from public.payment_reconciliation_report(30)
   where mismatch_class = 'finance_repair_open' and order_id = v_ord;
  perform set_config('request.jwt.claims', null, true);
  if v_n <> 0 then
    raise exception 'FAIL: resolved repair item still reported open'; end if;
end $$;
insert into pack values ('70_snapshot_repair_queue','PASS');

select step, result from pack order by step;
rollback;
