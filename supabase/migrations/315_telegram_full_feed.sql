-- Every update and request in Telegram, not only orders (Etch, Dec 30).
--
-- Triggers write one short line into private.activity_feed. They never call
-- the network, so an action is never slowed or blocked by Telegram. Every 20
-- seconds private.flush_activity_feed() sends what is waiting: things to check
-- now in one message, routine updates in another.
--
-- * One action is one line. 69 dishes imported together read "Menu changed at
--   X x69", because rows of one transaction with the same line are counted.
-- * Nothing is dropped. Repeats are counted, a long list goes on in the next
--   message, and a message Telegram refused is sent again (up to 3 times).
-- * Lines carry an order code, a restaurant name or an amount. Never a person's
--   name, phone, address, message text, document or payout detail, and never
--   the value of a setting.
--
-- New, paid and cancelled orders, dispatch and payment problems and site health
-- keep their existing immediate alerts.
-- Off switch: platform_settings.telegram_full_feed = false.
set local lock_timeout = '3s';

insert into public.platform_settings(key, value) values ('telegram_full_feed', 'true'::jsonb)
on conflict (key) do nothing;

create table private.activity_feed(
  id bigint generated always as identity primary key,
  txid bigint not null default txid_current(),
  urgent boolean not null,
  line text not null check (length(line) between 1 and 300),
  page text not null default '',
  hits integer not null default 1,
  created_at timestamptz not null default clock_timestamp(),
  sent_at timestamptz,
  delivery_id bigint,
  attempts smallint not null default 0
);
create unique index activity_feed_action on private.activity_feed(txid, md5(line || page), urgent);
create index activity_feed_waiting on private.activity_feed(urgent, id) where sent_at is null;
create index activity_feed_delivery on private.activity_feed(delivery_id) where delivery_id is not null;
alter table private.activity_feed enable row level security;
revoke all on private.activity_feed from public, anon, authenticated;

create function private.feed(p_line text, p_page text default '', p_urgent boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if nullif(btrim(p_line), '') is null then return; end if;
  if exists (select from public.platform_settings where key = 'telegram_full_feed' and value = 'false'::jsonb) then return; end if;
  insert into private.activity_feed(urgent, line, page) values (p_urgent, left(btrim(p_line), 300), coalesce(p_page, ''))
  on conflict (txid, md5(line || page), urgent) do update set hits = private.activity_feed.hits + 1;
end $$;
revoke all on function private.feed(text, text, boolean) from public, anon, authenticated;

create function private.feed_clean(p_text text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(nullif(left(btrim(regexp_replace(translate(p_text, '<>', ''), '\s+', ' ', 'g')), 40), ''), 'a restaurant')
$$;
create function private.feed_shop(p_restaurant uuid) returns text
language sql stable security definer set search_path = '' as $$
  select private.feed_clean((select name from public.restaurants where id = p_restaurant))
$$;
create function private.feed_order(p_order uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select '#' || short_code || ' · ' || private.feed_clean(restaurant_name) from public.orders where id = p_order), 'an order')
$$;
revoke all on function private.feed_clean(text) from public, anon, authenticated;
revoke all on function private.feed_shop(uuid) from public, anon, authenticated;
revoke all on function private.feed_order(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The alerts from migration 311 now travel in the "Check now" message. The
-- limit of 20 an hour is gone: repeats are counted instead of held back.
-- ---------------------------------------------------------------------------
create or replace function private.team_alert(p_kind text, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.activity_feed(urgent, line, page)
  values (true, left(btrim(regexp_replace(p_text, '\s*Open https://\S+\s*', ' ')), 300),
    coalesce(substring(p_text from 'https://admin[.]sharmeats[.]online(/\S*)'), ''))
  on conflict (txid, md5(line || page), urgent) do update set hits = private.activity_feed.hits + 1;
exception when others then
  raise warning 'team alert failed: %', sqlstate;
end $$;
revoke all on function private.team_alert(text, text) from public, anon, authenticated;

create or replace function private.support_reminder_sweep() returns integer
language plpgsql security definer set search_path = '' as $$
declare due integer;
begin
  if not private.support_is_open(now()) then return 0; end if;
  with marked as (
    update private.support_waiting w set reminded_at = now()
      where w.reminded_at is null and private.support_due_at(w.since) <= now()
      returning 1)
  select count(*) into due from marked;
  if due > 0 then
    perform private.team_alert('reminder', 'Support reminder: '
      || case when due = 1 then '1 customer is' else due || ' customers are' end
      || ' still waiting for a first reply past the target time. Open https://admin.sharmeats.online/support/');
  end if;
  return due;
end $$;
revoke all on function private.support_reminder_sweep() from public, anon, authenticated;
drop table private.team_alert_log;

-- ---------------------------------------------------------------------------
-- One trigger function for every table. An error is a warning, never a failure
-- of the action itself.
-- ---------------------------------------------------------------------------
create function private.feed_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  t text := tg_table_name;
  ins boolean := tg_op = 'INSERT';
  del boolean := tg_op = 'DELETE';
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  s text := r ->> 'status';
  moved boolean := tg_op = 'UPDATE' and (r ->> 'status') is distinct from (o ->> 'status');
  x text; n integer; fields text;
begin
  case t
  -- Orders ------------------------------------------------------------------
  when 'orders' then
    x := '#' || (r ->> 'short_code') || ' · ' || private.feed_clean(r ->> 'restaurant_name');
    if ins then
      if r ->> 'payment_method' is distinct from 'cash_on_delivery' and r ->> 'payment_status' is distinct from 'paid' then
        perform private.feed('💳 ' || x || ': placed, waiting for card payment', '/'); end if;
      return null;
    end if;
    if moved then
      if s in ('cancelled', 'rejected') then
        -- Cash and paid orders already have their own immediate alert.
        if r ->> 'payment_method' is distinct from 'cash_on_delivery' and o ->> 'payment_status' is distinct from 'paid' then
          perform private.feed('💳 ' || x || ': unpaid order closed', '/'); end if;
      else
        perform private.feed(case s when 'accepted' then '👍 ' || x || ': kitchen accepted'
          when 'preparing' then '🍳 ' || x || ': being prepared'
          when 'ready' then '📦 ' || x || ': ready for pickup'
          when 'out_for_delivery' then '🛵 ' || x || ': on the way'
          when 'delivered' then '✅ ' || x || ': delivered'
          else '🧾 ' || x || ': ' || replace(s, '_', ' ') end, '/');
      end if;
    end if;
    if r ->> 'assigned_driver_id' is distinct from o ->> 'assigned_driver_id' then
      perform private.feed('🛵 ' || x || case when o ->> 'assigned_driver_id' is null then ': rider assigned'
        when r ->> 'assigned_driver_id' is null then ': rider removed' else ': rider changed' end, '/'); end if;
    if r ->> 'payment_status' is distinct from o ->> 'payment_status' and r ->> 'payment_status' in ('failed', 'refunded') then
      perform private.feed('💳 ' || x || ': payment ' || (r ->> 'payment_status'), '/finance/', r ->> 'payment_status' = 'failed'); end if;
    if (r ->> 'rating_food' is distinct from o ->> 'rating_food' or r ->> 'rating_delivery' is distinct from o ->> 'rating_delivery')
       and coalesce(r ->> 'rating_food', r ->> 'rating_delivery') is not null then
      perform private.feed('⭐ ' || x || ': rated' || coalesce(' food ' || (r ->> 'rating_food') || '/5', '')
        || coalesce(' delivery ' || (r ->> 'rating_delivery') || '/5', ''), '/scorecards/',
        least((r ->> 'rating_food')::numeric, (r ->> 'rating_delivery')::numeric) <= 2); end if;
    if r ->> 'scheduled_for' is distinct from o ->> 'scheduled_for' then
      perform private.feed('⏰ ' || x || ': delivery time changed', '/'); end if;
  when 'order_assignments' then
    if ins or moved then
      x := private.feed_order((r ->> 'order_id')::uuid);
      perform private.feed(case s when 'offered' then '🛵 ' || x || ': offered to a rider'
        when 'accepted' then '🛵 ' || x || ': a rider accepted' when 'rejected' then '🛵 ' || x || ': a rider declined'
        when 'expired' then '🛵 ' || x || ': rider offer ran out of time' when 'reassigned' then '🛵 ' || x || ': moved to another rider' end, '/');
    end if;
  when 'order_refunds' then
    if ins or moved then perform private.feed('💸 ' || private.feed_order((r ->> 'order_id')::uuid) || ': refund of EGP ' || (r ->> 'amount_egp') || ' ' || s,
      '/finance/', s in ('requested', 'failed')); end if;
  when 'order_messages' then
    perform private.feed('💬 ' || private.feed_order((r ->> 'order_id')::uuid) || ': new chat message from the '
      || case r ->> 'sender_role' when 'customer' then 'customer' when 'driver' then 'rider' when 'merchant_staff' then 'kitchen' else 'team' end, '/');
  when 'order_shares' then
    if ins then perform private.feed('🔗 ' || private.feed_order((r ->> 'order_id')::uuid) || ': customer shared live tracking', '/'); end if;
  when 'delivery_proofs' then
    perform private.feed('📷 ' || private.feed_order((r ->> 'order_id')::uuid) || ': delivery photo added', '/delivery-operations/');
  when 'delivery_photo_reviews' then
    if ins then perform private.feed('📷 ' || private.feed_order((r ->> 'order_id')::uuid) || ': delivery photo needed', '/delivery-operations/');
    elsif o ->> 'resolved_at' is null and r ->> 'resolved_at' is not null then
      perform private.feed('📷 ' || private.feed_order((r ->> 'order_id')::uuid) || ': delivery photo settled', '/delivery-operations/'); end if;
  when 'payment_attempts' then
    if (ins or moved) and s in ('failed', 'expired') then
      perform private.feed('💳 ' || private.feed_order((r ->> 'order_id')::uuid) || ': card payment ' || s, '/finance/', s = 'failed'); end if;
  when 'order_handoff_issues' then
    x := private.feed_order((r ->> 'order_id')::uuid);
    if ins then perform private.feed('🚪 ' || x || ': ' || case r ->> 'kind' when 'restaurant_closed' then 'rider says the restaurant is closed'
        when 'customer_unreachable' then 'rider can''t reach the customer' else 'handoff problem' end, '/', true);
    elsif o ->> 'responded_at' is null and r ->> 'responded_at' is not null then perform private.feed('🚪 ' || x || ': handoff problem answered', '/');
    elsif o ->> 'resolved_at' is null and r ->> 'resolved_at' is not null then perform private.feed('🚪 ' || x || ': handoff problem solved', '/'); end if;
  when 'order_item_recoveries' then
    if ins then perform private.feed('🔁 ' || private.feed_order((r ->> 'order_id')::uuid) || ': kitchen can''t make an item and asked the customer', '/');
    elsif moved and s in ('approved', 'cancelled') then
      perform private.feed('🔁 ' || private.feed_order((r ->> 'order_id')::uuid) || ': item change ' || s, '/'); end if;
  when 'order_ops_events' then
    perform private.feed('⚠️ ' || private.feed_order((r ->> 'order_id')::uuid) || ': ' || case r ->> 'event'
        when 'opened' then 'needs attention' when 'conditions_changed' then 'problem changed' when 'claimed' then 'the team is on it'
        when 'released' then 'handed back to the team' when 'recovered' then 'back to normal' else 'problem solved' end
      || case when r ->> 'event' in ('opened', 'conditions_changed') then coalesce(' (' || (select string_agg(replace(v, '_', ' '), ', ')
          from jsonb_array_elements_text(case jsonb_typeof(r -> 'reasons') when 'array' then r -> 'reasons' else '[]' end) v) || ')', '') else '' end,
      '/', r ->> 'event' = 'opened');
  when 'meal_groups' then
    if ins then perform private.feed('👥 Group order started at ' || private.feed_shop((r ->> 'restaurant_id')::uuid), '/');
    elsif o ->> 'collected_by' is null and r ->> 'collected_by' is not null then
      perform private.feed('👥 Group order collected at ' || private.feed_shop((r ->> 'restaurant_id')::uuid), '/'); end if;
  when 'meal_requests' then
    if ins then perform private.feed('👥 Someone added meals to a group order', '/'); end if;
  when 'delivery_job_events' then
    perform private.feed('📮 Parcel ' || coalesce((select public_reference from public.delivery_jobs where id = (r ->> 'delivery_job_id')::uuid), '')
      || ': ' || replace(coalesce(r ->> 'to_status', r ->> 'event_type', 'update'), '_', ' '), '/delivery-operations/');

  -- Support -----------------------------------------------------------------
  when 'support_messages' then
    if (r ->> 'from_support')::boolean then
      perform private.feed(case when (r ->> 'automatic')::boolean then '💬 Automatic support reply sent' else '💬 The team replied to a customer in support' end, '/support/');
    -- The first unanswered message has its own alert. This trigger runs before that one.
    elsif exists (select from private.support_waiting w where w.user_id = (r ->> 'user_id')::uuid
        and w.case_id is not distinct from (r ->> 'case_id')::uuid) then
      perform private.feed('💬 A waiting customer wrote again in support', '/support/'); end if;
  when 'support_cases' then
    x := '🎫 Support case (' || replace(coalesce(r ->> 'reason_code', 'other'), '_', ' ') || ')'
      || case when r ->> 'order_id' is null then '' else ' ' || private.feed_order((r ->> 'order_id')::uuid) end;
    if ins then
      if r ->> 'priority' is distinct from 'urgent' then perform private.feed(x || ' opened', '/support/', true); end if;
    else
      if moved then perform private.feed(x || ' ' || case s when 'waiting_customer' then 'waits for the customer' when 'waiting_ops' then 'waits for the team'
        else 'is ' || replace(s, '_', ' ') end, '/support/'); end if;
      if r ->> 'assigned_to' is distinct from o ->> 'assigned_to' then
        perform private.feed(x || case when r ->> 'assigned_to' is null then ' was handed back' else ' was picked up' end, '/support/'); end if;
      if r ->> 'priority' is distinct from o ->> 'priority' then
        perform private.feed(x || ' is now ' || (r ->> 'priority') || ' priority', '/support/', r ->> 'priority' = 'urgent'); end if;
    end if;

  -- Restaurants -------------------------------------------------------------
  when 'restaurants' then
    x := private.feed_clean(r ->> 'name');
    if ins then perform private.feed('🍽️ Restaurant added: ' || x, '/onboarding/'); return null; end if;
    if del then perform private.feed('🍽️ Restaurant removed: ' || x, '/onboarding/', true); return null; end if;
    if r ->> 'onboarding_status' is distinct from o ->> 'onboarding_status' then
      perform private.feed('🍽️ ' || x || ': application ' || (r ->> 'onboarding_status'), '/onboarding/', r ->> 'onboarding_status' = 'submitted'); end if;
    if r ->> 'is_active' is distinct from o ->> 'is_active' then
      perform private.feed('🍽️ ' || x || case when (r ->> 'is_active')::boolean then ' is now visible to customers' else ' is now hidden from customers' end, '/onboarding/'); end if;
    if r ->> 'is_open' is distinct from o ->> 'is_open' then
      perform private.feed('🚦 ' || x || case when (r ->> 'is_open')::boolean then ' opened for orders' else ' closed for orders' end, '/'); end if;
    if r ->> 'busy_until' is distinct from o ->> 'busy_until' then
      perform private.feed('🚦 ' || x || case when r ->> 'busy_until' is null then ' is no longer busy' else ' marked itself busy' end, '/'); end if;
    select string_agg(label, ', ' order by ord) into fields from (values
      (1, 'name', 'name'), (2, 'description', 'description'), (3, 'cuisines', 'cuisines'), (4, 'cover_image', 'cover photo'), (5, 'logo', 'logo'),
      (6, 'logo_url', 'logo'), (7, 'zone', 'zone'), (8, 'geo', 'map position'), (9, 'address', 'address'), (10, 'phone', 'phone'), (11, 'website', 'website'),
      (12, 'min_order_egp', 'minimum order'), (13, 'delivery_fee_egp', 'delivery fee'), (14, 'prep_time_low', 'preparation time'), (15, 'promo', 'offer text'),
      (16, 'is_open_24h', 'opening hours'), (17, 'commission_pct', 'commission'), (18, 'accepts_cash', 'cash payments'), (19, 'accepts_card', 'card payments'),
      (20, 'fulfillment_type', 'delivery type'), (21, 'vertical_id', 'service type'), (22, 'featured_manual', 'featured place'), (23, 'kitchen_id', 'kitchen'))
      f(ord, col, label) where r -> col is distinct from o -> col;
    if fields is not null then perform private.feed('✏️ ' || x || ': changed ' || fields, '/onboarding/', r ->> 'commission_pct' is distinct from o ->> 'commission_pct'); end if;
  when 'restaurant_claims' then
    if moved then perform private.feed('🍽️ Claim for ' || private.feed_shop((r ->> 'restaurant_id')::uuid) || ' ' || s, '/claims/'); end if;
  when 'claim_verifications' then
    if ins then perform private.feed('🍽️ A restaurant claim passed the authority check', '/claims/'); end if;
  when 'on_the_spot_onboardings' then
    perform private.feed('🍽️ Signed up at the counter: ' || private.feed_shop((r ->> 'restaurant_id')::uuid), '/onboarding/');
  when 'partner_terms_acceptances' then
    perform private.feed('📝 ' || private.feed_shop((r ->> 'restaurant_id')::uuid) || ' accepted the partner terms', '/onboarding/');
  when 'merchant_payout_change_events' then
    -- On a restaurant that already trades, a changed payout can be fraud.
    perform private.feed('🏦 ' || private.feed_shop((r ->> 'restaurant_id')::uuid) || ': payout details added or changed', '/onboarding/',
      exists (select from public.restaurants where id = (r ->> 'restaurant_id')::uuid and is_active));
  when 'founding_agreements' then
    if ins then perform private.feed('📝 Founding rate recorded for ' || private.feed_shop((r ->> 'restaurant_id')::uuid), '/founding-rates/'); end if;
  when 'merchant_staff' then
    x := private.feed_shop((r ->> 'restaurant_id')::uuid);
    if ins then perform private.feed('🔑 ' || x || ': ' || (r ->> 'staff_role') || ' login added', '/onboarding/');
    elsif del then perform private.feed('🔑 ' || x || ': ' || (r ->> 'staff_role') || ' login removed', '/onboarding/');
    elsif r ->> 'staff_role' is distinct from o ->> 'staff_role' then
      perform private.feed('🔑 ' || x || ': a login is now ' || (r ->> 'staff_role'), '/onboarding/'); end if;
  when 'restaurant_service_settings' then
    x := private.feed_shop((r ->> 'restaurant_id')::uuid);
    if r -> 'weekly_hours' is distinct from o -> 'weekly_hours' and (not ins or jsonb_typeof(r -> 'weekly_hours') <> 'null') then
      perform private.feed('🕒 ' || x || ': opening hours changed', '/onboarding/'); end if;
    if r ->> 'paused_until' is distinct from o ->> 'paused_until' then
      perform private.feed('🚦 ' || x || case when r ->> 'paused_until' is null then ' takes orders again' else ' paused orders' end, '/'); end if;
  when 'menu_items' then
    x := private.feed_shop((r ->> 'restaurant_id')::uuid);
    if not ins and not del and r ->> 'is_available' is distinct from o ->> 'is_available' then
      perform private.feed('📋 ' || x || case when (r ->> 'is_available')::boolean then ': dish back on sale' else ': dish marked sold out' end, '/menu/'); end if;
    if ins then perform private.feed('📋 ' || x || ': dish added', '/menu/');
    elsif del then
      -- A deleted restaurant takes its menu along; that is one event already.
      if exists (select from public.restaurants where id = (r ->> 'restaurant_id')::uuid) then perform private.feed('📋 ' || x || ': dish removed', '/menu/'); end if;
    elsif r ->> 'price_egp' is distinct from o ->> 'price_egp' then perform private.feed('📋 ' || x || ': dish price changed', '/menu/');
    elsif r - array['is_available', 'restock_at', 'sort_order'] is distinct from o - array['is_available', 'restock_at', 'sort_order'] then
      perform private.feed('📋 ' || x || ': dish edited', '/menu/'); end if;
  when 'menu_sections' then
    if exists (select from public.restaurants where id = (r ->> 'restaurant_id')::uuid) and (ins or del or r ->> 'name' is distinct from o ->> 'name') then
      perform private.feed('📋 ' || private.feed_shop((r ->> 'restaurant_id')::uuid) || ': menu section changed', '/menu/'); end if;
  when 'modifiers' then
    select restaurant_id::text into x from public.menu_items where id = (r ->> 'item_id')::uuid;
    if x is not null then perform private.feed('📋 ' || private.feed_shop(x::uuid) || ': dish options changed', '/menu/'); end if;
  when 'modifier_options' then
    select i.restaurant_id::text into x from public.modifiers m join public.menu_items i on i.id = m.item_id where m.id = (r ->> 'modifier_id')::uuid;
    if x is not null then perform private.feed('📋 ' || private.feed_shop(x::uuid) || ': dish options changed', '/menu/'); end if;
  when 'restaurant_settlements' then
    x := private.feed_shop((r ->> 'restaurant_id')::uuid);
    if ins then perform private.feed('💼 Weekly restaurant statements prepared', '/finance/');
    elsif moved then perform private.feed('💼 ' || x || ': weekly statement ' || s || case when s = 'paid' then coalesce(' (EGP ' || (r ->> 'paid_amount_egp') || ')', '') else '' end, '/finance/'); end if;
    if (r ->> 'review_required')::boolean and not coalesce((o ->> 'review_required')::boolean, false) then
      perform private.feed('💼 ' || x || ': weekly statement needs a review', '/finance/', true); end if;

  -- Riders ------------------------------------------------------------------
  when 'driver_applications' then
    if moved then perform private.feed('🛵 Rider application: ' || case s when 'contacted' then 'under review' when 'needs_info' then 'needs information'
      when 'approved' then 'accepted for onboarding' when 'rejected' then 'not accepted' else s end, '/riders/'); end if;
    if not ins and o ->> 'provisioned_driver_id' is null and r ->> 'provisioned_driver_id' is not null then
      perform private.feed('🛵 Rider application linked to a rider login', '/riders/'); end if;
  when 'drivers' then
    if ins then perform private.feed('🛵 Rider added', '/riders/'); return null; end if;
    if del then perform private.feed('🛵 Rider removed', '/riders/'); return null; end if;
    if r ->> 'is_verified' is distinct from o ->> 'is_verified' then
      perform private.feed(case when (r ->> 'is_verified')::boolean then '🛵 Rider approved' else '🛵 Rider approval removed' end, '/riders/'); end if;
    if r ->> 'is_active' is distinct from o ->> 'is_active' then
      perform private.feed(case when (r ->> 'is_active')::boolean then '🛵 Rider switched on' else '🛵 Rider switched off' end, '/riders/'); end if;
    if moved and 'offline' in (s, o ->> 'status') then
      select count(*) into n from public.drivers where status <> 'offline';
      perform private.feed('🛵 A rider ' || case when s = 'offline' then 'went offline' else 'came online' end || ' (' || n || ' online now)', '/riders/'); end if;
    if r - array['status', 'is_verified', 'is_active', 'current_geo', 'last_ping_at', 'updated_at', 'rating']
       is distinct from o - array['status', 'is_verified', 'is_active', 'current_geo', 'last_ping_at', 'updated_at', 'rating'] then
      perform private.feed('🛵 Rider details changed', '/riders/'); end if;
  when 'driver_cash_ledger' then
    x := case when r ->> 'ref_order_id' is null then '' else ' ' || private.feed_order((r ->> 'ref_order_id')::uuid) end;
    perform private.feed('💵 ' || case r ->> 'reason' when 'cod_collected' then 'Rider collected' when 'hand_in' then 'Rider handed in'
        when 'cash_refund' then 'Cash refunded by a rider:' when 'write_off' then 'Rider cash written off:' else 'Rider cash corrected:' end
      || ' EGP ' || abs((r ->> 'delta_egp')::integer) || x, '/cash/', r ->> 'reason' = 'write_off');
  when 'driver_cod_limit_events' then
    if r ->> 'outcome' <> 'allowed' then perform private.feed('💵 Rider cash limit ' || replace(r ->> 'outcome', '_', ' ') || ' (holds EGP ' || (r ->> 'held_egp') || ')', '/cash/', r ->> 'outcome' = 'blocked'); end if;
  when 'driver_cod_overrides' then
    if ins then perform private.feed('💵 Rider cash limit lifted for a while', '/cash/'); end if;
  when 'driver_company_history' then perform private.feed('🛵 Rider''s delivery company changed', '/riders/');
  when 'driver_settlements' then
    if ins then perform private.feed('💼 Weekly rider statements prepared', '/driver-finance/');
    elsif moved then perform private.feed('💼 Rider statement ' || s || case when s = 'paid' then coalesce(' (EGP ' || (r ->> 'paid_amount_egp') || ')', '') else '' end, '/driver-finance/'); end if;
    if (r ->> 'review_required')::boolean and not coalesce((o ->> 'review_required')::boolean, false) then
      perform private.feed('💼 A rider statement needs a review', '/driver-finance/', true); end if;
  when 'settlement_receipts' then perform private.feed('💼 Settlement payment recorded: EGP ' || (r ->> 'amount_egp'), '/finance/');
  when 'kyc_documents' then
    x := case when r ->> 'subject_type' = 'driver' then 'a rider' else private.feed_shop((r ->> 'subject_id')::uuid) end;
    if ins then perform private.feed('📄 Document uploaded by ' || x, '/kyc/');
    elsif moved then perform private.feed('📄 Document ' || s || ' for ' || x, '/kyc/'); end if;

  -- Homemade meals and private chefs ----------------------------------------
  when 'kitchen_providers' then
    if ins then perform private.feed('👩‍🍳 New home cook or chef to review', '/kitchen-providers/', true);
    elsif moved then perform private.feed('👩‍🍳 Home cook or chef ' || s, '/kitchen-providers/', s = 'pending');
    elsif r is distinct from o then perform private.feed('👩‍🍳 A home cook or chef edited their profile', '/kitchen-providers/'); end if;
  when 'kitchen_batches' then
    perform private.feed(case when ins then '👩‍🍳 New homemade meal offered'
      when (r ->> 'closed')::boolean and not (o ->> 'closed')::boolean then '👩‍🍳 A homemade meal closed for orders'
      when r is distinct from o then '👩‍🍳 A homemade meal was edited' end, '/kitchen-providers/');
  when 'kitchen_bookings' then
    if ins or moved then perform private.feed(case when r ->> 'kind' = 'meal' then '👩‍🍳 Homemade meal order ' else '👨‍🍳 Private chef booking ' end
      || s || coalesce(' (EGP ' || round((r ->> 'total_egp')::numeric)::text || ')', ''), '/kitchen-providers/', s = 'requested'); end if;
  when 'kitchen_chef_hours' then perform private.feed('👨‍🍳 A chef changed their hours', '/kitchen-providers/');

  -- Customers, offers and messages ------------------------------------------
  when 'account_state_events' then
    if r ->> 'action' in ('user_blocked', 'user_unblocked') then
      perform private.feed('👤 Customer account ' || case r ->> 'action' when 'user_blocked' then 'blocked' else 'unblocked' end, ''); end if;
  when 'waitlist' then perform private.feed('📬 New waitlist sign-up', '');
  when 'credit_ledger' then
    perform private.feed('🎁 Customer credit ' || case when (r ->> 'delta_egp')::integer < 0 then 'used' else 'added' end || ': EGP ' || abs((r ->> 'delta_egp')::integer)
      || case r ->> 'reason' when 'sla_late' then ' (late order)' when 'redeem' then '' else ' (' || replace(r ->> 'reason', '_', ' ') || ')' end, '/finance/');
  when 'promo_codes' then
    x := case when r ->> 'owner_user_id' is null then 'Promo code ' || private.feed_clean(r ->> 'code') else 'A customer''s own promo code' end;
    if ins then perform private.feed('🎟️ ' || x || ' created', '/campaigns/');
    elsif del then perform private.feed('🎟️ ' || x || ' removed', '/campaigns/');
    elsif r ->> 'is_active' is distinct from o ->> 'is_active' then
      perform private.feed('🎟️ ' || x || case when (r ->> 'is_active')::boolean then ' switched on' else ' switched off' end, '/campaigns/');
    elsif r is distinct from o then perform private.feed('🎟️ ' || x || ' changed', '/campaigns/'); end if;
  when 'promo_redemptions' then
    if ins then perform private.feed('🎟️ Promo code used on ' || private.feed_order((r ->> 'order_id')::uuid) || ': EGP ' || (r ->> 'discount_egp') || ' off', '/');
    elsif o ->> 'released_at' is null and r ->> 'released_at' is not null then perform private.feed('🎟️ Promo code given back from a closed order', '/'); end if;
  when 'referrals' then
    if ins then perform private.feed('🤝 A friend''s referral code was used', '/campaigns/');
    elsif r ->> 'reward_status' is distinct from o ->> 'reward_status' then perform private.feed('🤝 Referral reward ' || (r ->> 'reward_status'), '/campaigns/'); end if;
  when 'push_campaigns' then
    if ins then perform private.feed('📣 Push campaign sent to ' || coalesce(r ->> 'recipients', '0') || ' people', '/campaigns/');
    elsif r ->> 'delivery_status' is distinct from o ->> 'delivery_status' then
      perform private.feed('📣 Push campaign ' || replace(r ->> 'delivery_status', '_', ' '), '/campaigns/', r ->> 'delivery_status' = 'failed'); end if;
  when 'lifecycle_sends' then
    if r ->> 'message_id' is not null and o ->> 'message_id' is null then
      perform private.feed('📣 Automatic customer reminder sent (' || replace(coalesce(r ->> 'lifecycle_event', 'other'), '_', ' ') || ')', '/campaigns/'); end if;
  when 'notification_consent_events' then
    perform private.feed('🔔 A customer turned ' || replace(coalesce(r ->> 'channel', 'app'), '_', ' ') || ' messages ' || case when (r ->> 'granted')::boolean then 'on' else 'off' end, '/campaigns/');
  when 'customer_loyalty', 'driver_loyalty', 'restaurant_loyalty' then
    if not ins and r ->> 'tier' is distinct from o ->> 'tier' then
      perform private.feed('🏅 ' || case t when 'customer_loyalty' then 'Customer' when 'driver_loyalty' then 'Rider'
        else private.feed_shop((r ->> 'restaurant_id')::uuid) end || ' loyalty level is now ' || (r ->> 'tier'), ''); end if;
  when 'sponsored_placements' then
    x := '📌 Sponsored place for ' || private.feed_shop((r ->> 'restaurant_id')::uuid);
    if ins then perform private.feed(x || ' booked (EGP ' || (r ->> 'fee_egp') || ')', '/sponsored/');
    elsif o ->> 'paid_at' is null and r ->> 'paid_at' is not null then perform private.feed(x || ' paid', '/sponsored/');
    elsif o ->> 'cancelled_at' is null and r ->> 'cancelled_at' is not null then perform private.feed(x || ' cancelled', '/sponsored/');
    elsif o ->> 'refunded_at' is null and r ->> 'refunded_at' is not null then perform private.feed(x || ' refunded', '/sponsored/'); end if;

  -- Team access and settings ------------------------------------------------
  when 'ops_member_events' then
    perform private.feed('🔐 Team access: ' || replace(r ->> 'action', '_', ' '), '/security/', true);
  when 'platform_owner_events', 'platform_operator_capability_events', 'delivery_access_events' then
    perform private.feed('🔐 Permission change: ' || replace(coalesce(r ->> 'action', 'changed'), '_', ' '), '/security/', true);
  when 'platform_settings' then
    -- The name only: some values are secrets. Machine bookkeeping stays out.
    if r ->> 'key' !~ '_last_' and (ins or del or r -> 'value' is distinct from o -> 'value') then
      perform private.feed('⚙️ Setting changed: ' || replace(r ->> 'key', '_', ' '), '/security/'); end if;
  when 'fx_rates' then
    if ins then perform private.feed('💱 Exchange rate updated: ' || (r ->> 'quote_currency'), '/finance/'); end if;
  when 'vertical_launch_events' then
    perform private.feed('⚙️ Service ' || (r ->> 'vertical_id') || ': ' || case when r ->> 'previous_is_active' is distinct from r ->> 'new_is_active'
      then case when (r ->> 'new_is_active')::boolean then 'switched on' else 'switched off' end else 'now ' || replace(r ->> 'new_stage', '_', ' ') end, '');
  when 'merchant_vertical_events' then
    perform private.feed('⚙️ ' || private.feed_shop((r ->> 'restaurant_id')::uuid) || ' moved to ' || coalesce(r ->> 'new_vertical_id', 'another service'), '/onboarding/');
  when 'vertical_private_access_events' then perform private.feed('⚙️ Early access to a service ' || replace(r ->> 'action', '_', ' '), '');
  else
    -- Setup tables: say which one changed.
    if ins or del or r - 'updated_at' is distinct from o - 'updated_at' then
      perform private.feed('⚙️ Changed: ' || case t when 'zones' then 'delivery zones' when 'delivery_fee_rules' then 'delivery fees' when 'service_areas' then 'service areas'
        when 'delivery_service_configs' then 'parcel delivery setup' when 'delivery_pricing_versions' then 'parcel prices' when 'kitchens' then 'shared kitchens'
        when 'delivery_companies' then 'delivery companies' when 'acquisition_partners' then 'marketing partners' when 'cities' then 'cities' when 'hotels' then 'hotels'
        when 'verticals' then 'services' when 'vertical_categories' then 'service categories' when 'payment_reconciliation_exclusions' then 'payment check exceptions'
        else replace(t, '_', ' ') end, ''); end if;
  end case;
  return null;
exception when others then
  raise warning 'activity feed skipped % on %: %', tg_op, tg_table_name, sqlstate;
  return null;
end $$;
revoke all on function private.feed_event() from public, anon, authenticated;

-- Which tables, and which changes. "aa_" makes the feed run before the support
-- waiting trigger, which decides whether a message is the first one.
do $$
declare w text[];
begin
  foreach w slice 1 in array array[
    ['public.orders', 'insert or update of status, assigned_driver_id, payment_status, rating_food, rating_delivery, scheduled_for'],
    ['public.order_assignments', 'insert or update of status'], ['public.order_refunds', 'insert or update of status'],
    ['public.order_messages', 'insert'], ['public.order_shares', 'insert'], ['public.delivery_proofs', 'insert'],
    ['private.delivery_photo_reviews', 'insert or update'], ['public.payment_attempts', 'insert or update of status'],
    ['private.order_handoff_issues', 'insert or update'], ['private.order_item_recoveries', 'insert or update of status'],
    ['private.order_ops_events', 'insert'], ['private.meal_groups', 'insert or update'], ['private.meal_requests', 'insert'],
    ['public.delivery_job_events', 'insert'],
    ['public.support_messages', 'insert'], ['public.support_cases', 'insert or update of status, assigned_to, priority'],
    ['public.restaurants', 'insert or update or delete'], ['public.restaurant_claims', 'update of status'], ['private.claim_verifications', 'insert'],
    ['private.on_the_spot_onboardings', 'insert'], ['private.partner_terms_acceptances', 'insert'],
    ['private.merchant_payout_change_events', 'insert'], ['private.founding_agreements', 'insert'],
    ['public.merchant_staff', 'insert or update or delete'], ['private.restaurant_service_settings', 'insert or update'],
    ['public.menu_items', 'insert or update or delete'], ['public.menu_sections', 'insert or update or delete'],
    ['public.modifiers', 'insert or update or delete'], ['public.modifier_options', 'insert or update or delete'],
    ['public.restaurant_settlements', 'insert or update'],
    ['public.driver_applications', 'update'],
    ['public.drivers', 'insert or delete or update of status, is_verified, is_active, name, phone, vehicle, plate, photo, photo_url, home_zone, payout_method, payout_wallet, payout_iban, payout_holder, payout_bank_name'],
    ['public.driver_cash_ledger', 'insert'], ['public.driver_cod_limit_events', 'insert'], ['public.driver_cod_overrides', 'insert'],
    ['public.driver_company_history', 'insert'], ['public.driver_settlements', 'insert or update'], ['private.settlement_receipts', 'insert'],
    ['public.kyc_documents', 'insert or update of status'],
    ['private.kitchen_providers', 'insert or update'], ['private.kitchen_batches', 'insert or update'],
    ['private.kitchen_bookings', 'insert or update of status'], ['private.kitchen_chef_hours', 'insert or update'],
    ['private.account_state_events', 'insert'], ['public.waitlist', 'insert'], ['public.credit_ledger', 'insert'],
    ['public.promo_codes', 'insert or update or delete'], ['public.promo_redemptions', 'insert or update'], ['public.referrals', 'insert or update'],
    ['public.push_campaigns', 'insert or update of delivery_status'], ['public.lifecycle_sends', 'insert or update of message_id'],
    ['public.notification_consent_events', 'insert'], ['public.customer_loyalty', 'update of tier'], ['public.driver_loyalty', 'update of tier'],
    ['public.restaurant_loyalty', 'update of tier'], ['public.sponsored_placements', 'insert or update of paid_at, cancelled_at, refunded_at'],
    ['private.ops_member_events', 'insert'], ['private.platform_owner_events', 'insert'], ['private.platform_operator_capability_events', 'insert'],
    ['private.delivery_access_events', 'insert'], ['public.platform_settings', 'insert or update or delete'], ['public.fx_rates', 'insert'],
    ['public.vertical_launch_events', 'insert'], ['public.merchant_vertical_events', 'insert'], ['public.vertical_private_access_events', 'insert'],
    ['public.zones', 'insert or update or delete'], ['public.delivery_fee_rules', 'insert or update or delete'], ['public.service_areas', 'insert or update or delete'],
    ['public.delivery_service_configs', 'insert or update or delete'], ['public.delivery_pricing_versions', 'insert or update or delete'],
    ['public.kitchens', 'insert or update or delete'], ['public.delivery_companies', 'insert or update or delete'],
    ['public.acquisition_partners', 'insert or update or delete'], ['public.cities', 'insert or update or delete'], ['public.hotels', 'insert or update or delete'],
    ['public.verticals', 'insert or update or delete'], ['public.vertical_categories', 'insert or update or delete'],
    ['public.payment_reconciliation_exclusions', 'insert or update or delete']
  ] loop
    -- A disposable database may leave out a module this file does not need.
    if to_regclass(w[1]) is null then
      raise notice 'activity feed: % is not here, skipped', w[1];
    else
      execute format('create trigger aa_activity_feed after %s on %s for each row execute function private.feed_event()', w[2], w[1]);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Users count. Read from the sign-in records on a schedule, so nothing is added
-- to sign-in itself. A customer is a signed-up, confirmed account. App openings
-- without an account are guests and are counted apart. Our own and test
-- accounts are left out where the address or name shows it.
-- ---------------------------------------------------------------------------
create table private.known_accounts(
  user_id uuid primary key,
  counted boolean not null,
  seen_at timestamptz not null default now()
);
alter table private.known_accounts enable row level security;
revoke all on private.known_accounts from public, anon, authenticated;

create function private.signed_up_accounts() returns table(user_id uuid, counted boolean)
language sql stable security definer set search_path = '' as $$
  select a.id, u.role::text = 'customer'
      and coalesce(a.email, '') !~* '@(sharmeats[.][a-z]+|beyondmngmt[.]ae|example[.](com|org))$'
      and coalesce(a.email, '') !~* '(^|[._+-])(test|qa|demo|review)([._+0-9-]|@)'
      and coalesce(u.display_name, '') !~* '\m(test|qa|demo|app review)\M'
    from auth.users a join public.users u on u.id = a.id
   where not coalesce(a.is_anonymous, false) and coalesce(a.phone_confirmed_at, a.email_confirmed_at) is not null
$$;
revoke all on function private.signed_up_accounts() from public, anon, authenticated;
insert into private.known_accounts(user_id, counted, seen_at) select s.user_id, s.counted, now() - interval '30 days' from private.signed_up_accounts() s;

create function private.users_line() returns text
language sql stable security definer set search_path = '' as $$
  select (select count(*) from private.signed_up_accounts() where counted) || ' customers signed up, '
      || (select count(*) from auth.users where is_anonymous) || ' guests'
$$;
revoke all on function private.users_line() from public, anon, authenticated;

create function private.track_signups() returns void
language plpgsql security definer set search_path = '' as $$
declare joined integer; gone integer;
begin
  with fresh as (
    insert into private.known_accounts(user_id, counted) select s.user_id, s.counted from private.signed_up_accounts() s
     where not exists (select from private.known_accounts k where k.user_id = s.user_id)
    on conflict do nothing returning counted)
  select count(*) filter (where counted) into joined from fresh;
  with lost as (
    delete from private.known_accounts k where not exists (select from auth.users a where a.id = k.user_id) returning counted)
  select count(*) filter (where counted) into gone from lost;
  -- A customer who became a restaurant or rider login is counted there instead.
  update private.known_accounts k set counted = s.counted from private.signed_up_accounts() s
   where s.user_id = k.user_id and s.counted is distinct from k.counted;
  if joined > 0 then perform private.feed('👤 ' || case when joined = 1 then 'New customer signed up' else joined || ' new customers signed up' end
    || '. Now ' || private.users_line(), ''); end if;
  if gone > 0 then perform private.feed('👤 ' || case when gone = 1 then 'A customer deleted their account' else gone || ' customers deleted their accounts' end
    || '. Now ' || private.users_line(), ''); end if;
end $$;
revoke all on function private.track_signups() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The sender.
-- ---------------------------------------------------------------------------
create function private.flush_activity_feed() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  kind boolean; pool bigint[]; took bigint[]; g record; body text; piece text; last_page text; delivery bigint; sent integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('activity-feed', 0)) then return 0; end if;
  begin
    perform private.track_signups();
  exception when others then raise warning 'sign-up count failed: %', sqlstate;
  end;
  delete from private.activity_feed where sent_at < now() - interval '14 days';
  -- Telegram refused it: put the lines back, three tries in all.
  update private.activity_feed f set sent_at = null, delivery_id = null
    from public.ops_alert_deliveries d
   where d.id = f.delivery_id and d.ok is false and f.attempts < 3 and f.created_at > now() - interval '6 hours';

  foreach kind in array array[true, false] loop
    select array_agg(id) into pool from (select id from private.activity_feed where sent_at is null and urgent = kind order by id limit 2000) p;
    continue when pool is null;
    body := ''; took := '{}'; last_page := null;
    for g in
      select l.line, l.page, l.n, l.ids from (
        select f.line, f.page, sum(f.hits) as n, array_agg(f.id) as ids, min(f.id) as first,
               min(min(f.id)) over (partition by f.page) as page_first
          from private.activity_feed f where f.id = any(pool) group by f.line, f.page) l
       order by l.page_first, l.page, l.first
    loop
      piece := case when last_page is not null and last_page <> g.page then private.feed_link(last_page) else '' end
        || E'\n• ' || g.line || case when g.n > 1 then ' ×' || g.n else '' end;
      -- Telegram takes 4,096 characters. The rest goes in the next message.
      exit when length(body) + length(piece) > 3200;
      body := body || piece; took := took || g.ids; last_page := g.page;
    end loop;
    body := case when kind then '🔴 Check now' else 'ℹ️ Updates' end || body || private.feed_link(last_page);
    perform public.ops_alert(body);
    select max(id) into delivery from public.ops_alert_deliveries where alert_text = body and created_at >= now();
    update private.activity_feed set sent_at = now(), delivery_id = delivery, attempts = attempts + 1 where id = any(took);
    sent := sent + 1;
  end loop;
  return sent;
end $$;
create function private.feed_link(p_page text) returns text
language sql immutable set search_path = '' as $$
  select case when coalesce(p_page, '') = '' then '' else E'\n   admin.sharmeats.online' || p_page end
$$;
revoke all on function private.flush_activity_feed() from public, anon, authenticated;
revoke all on function private.feed_link(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The daily summary gains the users count. Orders part unchanged (117).
-- ---------------------------------------------------------------------------
create or replace function public.ops_daily_digest()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_on     bool;
  v_day    date;
  v_from   timestamptz;
  v_orders int;
  v_gone   int;
  v_rev    bigint;
  v_text   text;
  v_last   timestamptz;
begin
  select coalesce((value #>> '{}')::bool, false) into v_on
    from public.platform_settings where key = 'ops_daily_digest_enabled';
  if not coalesce(v_on, false) then
    return;
  end if;

  -- "Today" in Cairo regardless of when the UTC cron fires.
  v_day  := (now() at time zone 'Africa/Cairo')::date;
  v_from := v_day::timestamp at time zone 'Africa/Cairo';

  select count(*),
         count(*) filter (where status in ('cancelled', 'rejected')),
         coalesce(sum(total_egp) filter (where status not in ('cancelled', 'rejected')), 0)
    into v_orders, v_gone, v_rev
    from public.orders
   where placed_at >= v_from and placed_at < v_from + interval '1 day';

  if v_orders = 0 then
    -- Still sends: the zero-day line is the pipeline's daily heartbeat.
    v_text := '📊 ' || to_char(v_day, 'DD Mon') || ': no orders';
  else
    v_text := '📊 ' || to_char(v_day, 'DD Mon') || ': '
           || v_orders || ' order' || case when v_orders = 1 then '' else 's' end
           || ' · EGP ' || to_char(v_rev, 'FM9,999,999')
           || case when v_gone > 0 then ' · ' || v_gone || ' ❌' else '' end;
  end if;

  begin
    -- "Since the last summary", which is a day unless one was missed.
    select greatest(max(created_at), now() - interval '7 days') into v_last
      from public.ops_alert_deliveries where alert_text like '📊%';
    v_last := coalesce(v_last, now() - interval '1 day');
    v_text := v_text || E'\n👤 Customers: ' || (select count(*) from private.signed_up_accounts() where counted)
      || ' (+' || (select count(*) from private.known_accounts where counted and seen_at > v_last) || ' since the last summary)'
      || E'\n👋 Guests without an account: ' || (select count(*) from auth.users where is_anonymous)
      || ' (+' || (select count(*) from auth.users where is_anonymous and created_at > v_last) || ')';
  exception when others then
    raise warning 'users count failed: %', sqlstate;
  end;

  perform public.ops_alert(v_text);
exception when others then
  raise warning 'ops_daily_digest failed: % (%)', sqlerrm, sqlstate;
end;
$$;
revoke all on function public.ops_daily_digest() from public, anon, authenticated;

do $$ begin
  if exists (select from pg_namespace where nspname = 'cron') then
    perform cron.schedule('sharmeats-activity-feed', '20 seconds', 'select private.flush_activity_feed();');
  end if;
end $$;
