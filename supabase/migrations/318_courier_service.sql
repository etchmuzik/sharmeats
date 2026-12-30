-- 318_courier_service.sql
--
-- Courier ("Send a parcel"): the customer, rider and operator halves of the
-- delivery-job model that migs 190-193 built dark. Nothing here opens the
-- service: Sharm stays disabled + closed, so every customer call below answers
-- "not available" until an operator with delivery_config opens it.
--
-- Shape of the service: one parcel, address to address inside the service area,
-- fixed price before booking, sender pays the rider in cash at pickup, a code
-- at pickup, delivery and return, one job (food or parcel) per rider at a time.
--
-- Food paths touched, additively: driver_has_live_job and driver_slot_free now
-- also count parcels, weekly rider statements and the cash report also count
-- parcel earnings, and the push helpers learn the courier events. With no
-- parcel jobs each of them returns exactly what it returned before.

-- ================= CONFIG AND CONSTRAINTS =================
alter table public.delivery_service_configs
  add column auto_offer boolean not null default false,
  add column offer_radius_m int not null default 5000 check (offer_radius_m between 500 and 30000),
  add column request_ttl_minutes int not null default 60 check (request_ttl_minutes between 10 and 720);
comment on column public.delivery_service_configs.auto_offer is
  'Off: an operator offers each parcel to a rider. On: courier_sweep offers it to the nearest free rider. Mig 318.';
comment on column public.delivery_service_configs.request_ttl_minutes is
  'A request no rider has taken for this long is closed and the sender told. Nothing has been paid by then. Mig 318.';

-- ================= PARCEL RULES AND TERMS =================
-- The owner's rules of Dec 30: the sender pays in cash at pickup, prices stay as
-- mig 192 set them, the team picks the rider (auto_offer off), a parcel is worth
-- at most EGP 1,000, and a lost or damaged one is paid back at its declared value.
-- Quotes and jobs keep the version they were made under, so this is a new
-- version, not an edit. "provisional" keeps it from the public until the owner
-- approves the wording; the words live here so a change needs no app release.
alter table public.delivery_parcel_policy_versions
  add column terms jsonb not null default '{}' check (jsonb_typeof(terms) = 'object');
do $mig$
declare v_old uuid; v_new uuid; v_area uuid;
begin
  select c.service_area_id, c.parcel_policy_version_id into v_area, v_old
    from public.delivery_service_configs c join public.service_areas a on a.id = c.service_area_id where a.slug = 'sharm-core';
  if v_old is null then return; end if;
  insert into public.delivery_parcel_policy_versions (prohibited_goods_version, terms_version, status, approved_at, terms)
  values ('prohibited-v1-provisional', 'delivery-terms-v2-provisional', 'approved', now(), $terms${
  "en": [
    "One parcel per booking: up to 10 kg, worth up to 1,000 EGP.",
    "We don't carry cash, medicine, weapons, flammable items or anything illegal. The rider may ask what is inside and can refuse a parcel.",
    "Pack it well and enter its true value.",
    "You see the price before you book. You, the sender, pay the rider in cash when they collect the parcel.",
    "You can cancel for free until the rider reaches the pickup.",
    "The rider hands the parcel to whoever gives the delivery code, so share the code only with your receiver.",
    "If nobody can receive it, the rider brings it back to you. The price is not refunded.",
    "If we lose or damage your parcel, we pay you back the value you entered, up to 1,000 EGP. Tell us in Support within 48 hours. We may ask for a photo or proof of the value.",
    "We don't pay for items we don't carry, or for damage caused by poor packing.",
    "These terms don't take away any rights you have under Egyptian law."
  ],
  "ar": [
    "طرد واحد لكل حجز: حتى 10 كجم، وبقيمة حتى 1,000 جنيه.",
    "لا ننقل النقود أو الأدوية أو الأسلحة أو المواد القابلة للاشتعال أو أي شيء غير قانوني. يحق للمندوب أن يسأل عن المحتوى وأن يرفض الطرد.",
    "غلّف الطرد جيدًا واكتب قيمته الحقيقية.",
    "ترى السعر قبل الحجز. أنت، المرسل، تدفع للمندوب نقدًا عند استلامه الطرد منك.",
    "يمكنك الإلغاء مجانًا حتى يصل المندوب إلى مكان الاستلام.",
    "يسلّم المندوب الطرد لمن يعطيه رمز التسليم، فلا ترسل الرمز إلا إلى المستلم.",
    "إذا لم يتمكن أحد من استلام الطرد، يعيده المندوب إليك. لا يُسترد السعر المدفوع.",
    "إذا فقدنا طردك أو أتلفناه، ندفع لك القيمة التي كتبتها، حتى 1,000 جنيه. أخبرنا عبر الدعم خلال 48 ساعة. قد نطلب صورة أو ما يثبت القيمة.",
    "لا ندفع عن الأشياء التي لا ننقلها، ولا عن تلف سببه سوء التغليف.",
    "لا تنتقص هذه الشروط من أي حق لك بموجب القانون المصري."
  ],
  "ru": [
    "Одна посылка на заказ: до 10 кг и стоимостью до 1 000 EGP.",
    "Мы не перевозим наличные, лекарства, оружие, горючие предметы и всё незаконное. Курьер может спросить, что внутри, и отказаться от посылки.",
    "Хорошо упакуйте посылку и укажите её настоящую стоимость.",
    "Вы видите цену до заказа. Вы, отправитель, платите курьеру наличными, когда он забирает посылку.",
    "Отменить можно бесплатно, пока курьер не приехал за посылкой.",
    "Курьер отдаёт посылку тому, кто назовёт код доставки, поэтому сообщите код только получателю.",
    "Если посылку некому принять, курьер вернёт её вам. Цена доставки не возвращается.",
    "Если мы потеряем или повредим посылку, мы вернём указанную вами стоимость, до 1 000 EGP. Сообщите в поддержку в течение 48 часов. Мы можем попросить фото или подтверждение стоимости.",
    "Мы не платим за предметы, которые не перевозим, и за повреждения из-за плохой упаковки.",
    "Эти условия не ограничивают ваши права по законам Египта."
  ],
  "it": [
    "Un pacco per prenotazione: fino a 10 kg e del valore massimo di 1.000 EGP.",
    "Non trasportiamo contanti, medicinali, armi, oggetti infiammabili o qualsiasi cosa illegale. Il rider può chiedere cosa c'è dentro e può rifiutare il pacco.",
    "Imballa bene il pacco e indica il suo valore reale.",
    "Vedi il prezzo prima di prenotare. Tu, il mittente, paghi il rider in contanti quando ritira il pacco.",
    "Puoi annullare gratis finché il rider non arriva al punto di ritiro.",
    "Il rider consegna il pacco a chi gli dà il codice di consegna, quindi invia il codice solo al destinatario.",
    "Se nessuno può riceverlo, il rider te lo riporta. Il prezzo non viene rimborsato.",
    "Se perdiamo o danneggiamo il pacco, ti rimborsiamo il valore che hai indicato, fino a 1.000 EGP. Scrivi all'assistenza entro 48 ore. Potremmo chiedere una foto o una prova del valore.",
    "Non rimborsiamo oggetti che non trasportiamo, né danni causati da un imballaggio inadeguato.",
    "Queste condizioni non tolgono alcun diritto previsto dalla legge egiziana."
  ],
  "de": [
    "Ein Paket pro Buchung: bis 10 kg und bis 1.000 EGP Wert.",
    "Wir befördern kein Bargeld, keine Medikamente, Waffen, brennbaren Gegenstände und nichts Illegales. Der Fahrer darf nach dem Inhalt fragen und ein Paket ablehnen.",
    "Verpacke das Paket gut und gib seinen wahren Wert an.",
    "Du siehst den Preis vor der Buchung. Du als Absender zahlst dem Fahrer bar, wenn er das Paket abholt.",
    "Du kannst kostenlos stornieren, bis der Fahrer am Abholort ist.",
    "Der Fahrer übergibt das Paket der Person, die den Zustellcode nennt. Gib den Code nur dem Empfänger.",
    "Kann niemand das Paket annehmen, bringt der Fahrer es dir zurück. Der Preis wird nicht erstattet.",
    "Wenn wir dein Paket verlieren oder beschädigen, zahlen wir dir den angegebenen Wert zurück, bis 1.000 EGP. Melde dich innerhalb von 48 Stunden beim Support. Wir können ein Foto oder einen Wertnachweis verlangen.",
    "Wir zahlen nicht für Gegenstände, die wir nicht befördern, und nicht für Schäden durch schlechte Verpackung.",
    "Diese Bedingungen schränken deine Rechte nach ägyptischem Recht nicht ein."
  ]
}$terms$)
  returning id into v_new;
  insert into public.delivery_parcel_bands (policy_version_id, band_code, max_weight_kg, max_declared_value_egp)
  select v_new, band_code, max_weight_kg, 1000 from public.delivery_parcel_bands where policy_version_id = v_old;
  insert into public.delivery_parcel_categories (policy_version_id, category, is_allowed)
  select v_new, category, is_allowed from public.delivery_parcel_categories where policy_version_id = v_old;
  update public.delivery_service_configs set parcel_policy_version_id = v_new where service_area_id = v_area;
  update public.delivery_parcel_policy_versions set status = 'retired' where id = v_old;
end;
$mig$;

-- ================= CUSTOMER JOBS =================
alter table private.delivery_quotes drop constraint delivery_quotes_requester_kind_check;
alter table private.delivery_quotes add constraint delivery_quotes_requester_kind_check
  check (requester_kind in ('internal','customer'));

alter table public.delivery_jobs
  add column terms_accepted_at timestamptz,
  add column cash_collected_at timestamptz,
  drop constraint delivery_jobs_payment_method_check,
  add constraint delivery_jobs_payment_method_check
    check (payment_method in ('internal','merchant_invoice','merchant_prepaid','card','cash')),
  -- requester_user_id is ON DELETE SET NULL, so the old shape (customer rows
  -- must keep a user) would have made deleting the account fail.
  drop constraint delivery_jobs_identity_shape,
  add constraint delivery_jobs_identity_shape check (
    (requester_kind = 'internal' and requester_user_id is null
       and requester_restaurant_id is null and internal_reason is not null)
    or (requester_kind = 'merchant' and requester_user_id is not null
       and requester_restaurant_id is not null)
    or (requester_kind = 'customer' and requester_restaurant_id is null
       and payment_method in ('cash','card') and terms_accepted_at is not null)
  );
create index delivery_jobs_driver_idx on public.delivery_jobs (assigned_driver_id)
  where assigned_driver_id is not null;

-- A request that nobody takes is closed by the sweep.
update private.delivery_job_transitions
   set allowed_actor_kinds = allowed_actor_kinds || array['system']
 where from_status = 'requested' and to_status = 'cancelled'
   and not 'system' = any (allowed_actor_kinds);

-- ================= OFFERS, CODES, EARNINGS =================
create table private.delivery_job_assignments (
  id uuid primary key default gen_random_uuid(),
  delivery_job_id uuid not null references public.delivery_jobs(id) on delete restrict,
  driver_id uuid not null references public.drivers(id) on delete restrict,
  status text not null default 'offered'
    check (status in ('offered','accepted','rejected','expired','cancelled','completed')),
  assigned_by uuid,                       -- null: offered automatically
  offered_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  responded_at timestamptz
);
-- One live offer or rider per parcel, one live parcel per rider.
create unique index delivery_job_assignments_one_live
  on private.delivery_job_assignments (delivery_job_id) where status in ('offered','accepted');
create unique index delivery_job_assignments_one_per_driver
  on private.delivery_job_assignments (driver_id) where status = 'accepted';
create index delivery_job_assignments_driver_idx on private.delivery_job_assignments (driver_id, status);
revoke all on table private.delivery_job_assignments from public, anon, authenticated;

-- Codes the sender sees in the app and gives to the rider (pickup, return) or
-- to the receiver (delivery). Encrypted like the contacts; the rider's app
-- never receives them.
create table private.delivery_job_codes (
  delivery_job_id uuid primary key references public.delivery_jobs(id) on delete restrict,
  pickup_ciphertext bytea not null,
  delivery_ciphertext bytea not null,
  return_ciphertext bytea not null,
  wrong_attempts int not null default 0
);
revoke all on table private.delivery_job_codes from public, anon, authenticated;

create function private.courier_new_code() returns text
language sql volatile set search_path = '' as $$
  select lpad(((('x' || left(replace(gen_random_uuid()::text, '-', ''), 8))::bit(32)::bigint) % 10000)::text, 4, '0')
$$;

create function private.courier_make_codes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.delivery_job_codes(delivery_job_id, pickup_ciphertext, delivery_ciphertext, return_ciphertext)
  values (new.id, private.delivery_encrypt(private.courier_new_code()),
          private.delivery_encrypt(private.courier_new_code()),
          private.delivery_encrypt(private.courier_new_code()));
  return null;
end $$;
create trigger courier_make_codes after insert on public.delivery_jobs
  for each row execute function private.courier_make_codes();

-- What riders earned on parcels. A returned parcel was carried both ways and
-- pays the same quoted earning.
create view private.courier_earnings as
  select j.id as job_id, j.public_reference as reference, j.assigned_driver_id as driver_id,
         coalesce(j.delivered_at, j.returned_at) as finished_at, j.quoted_driver_earning_egp as earning_egp
    from public.delivery_jobs j
   where j.status in ('delivered','returned','completed') and j.assigned_driver_id is not null
     and coalesce(j.delivered_at, j.returned_at) is not null;
revoke all on private.courier_earnings from public, anon, authenticated;

-- ================= ONE JOB PER RIDER, FOOD OR PARCEL =================
create or replace function private.driver_has_live_job(p_driver_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1
      from public.order_assignments oa
      join public.orders o on o.id = oa.order_id
     where oa.driver_id = p_driver_id
       and oa.status = 'accepted'
       -- POSITIVE list (design-field step 1(3)). A live job extends a driver's
       -- authority (keep on_job, finish, chat, collect cash), so any
       -- order_status_type label added later must NOT count until this list
       -- is revisited on purpose.
       and o.status in ('placed', 'accepted', 'preparing', 'ready',
                        'picked_up', 'out_for_delivery')
  ) or exists (
    -- [318] delivery_job_transition closes the assignment with the parcel.
    select 1 from private.delivery_job_assignments a
     where a.driver_id = p_driver_id and a.status = 'accepted'
  );
$$;

create or replace function private.driver_slot_free(p_driver uuid, p_exclude uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select not private.driver_has_live_job(p_driver) and not exists (
    select from public.order_assignments a join public.orders o on o.id=a.order_id
    where a.driver_id=p_driver and a.id is distinct from p_exclude and a.status='offered'
      and a.offer_expires_at>clock_timestamp() and o.status in ('placed','accepted','preparing','ready'))
  and not exists (
    select from private.delivery_job_assignments a
    where a.driver_id=p_driver and a.id is distinct from p_exclude and a.status='offered'
      and a.expires_at>clock_timestamp())
$$;

-- Same conditions as guard_driver_offer, under the same drivers-row lock, so a
-- food offer and a parcel offer for one rider are decided one after the other.
-- Parcels go only to riders the team has allowed (delivery_driver_pilot_access),
-- because older rider apps cannot show a parcel offer.
create function private.courier_driver_ready(p_driver uuid, p_area uuid, p_exclude uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare rider public.drivers;
begin
  select * into rider from public.drivers where id = p_driver for update;
  return found and rider.status = 'online' and rider.current_geo is not null
    and coalesce(rider.last_ping_at, '-infinity') > now() - make_interval(secs => coalesce(
      (select (value #>> '{}')::int from public.platform_settings where key = 'dispatch_max_ping_age_seconds'), 300))
    and private.driver_can_work(rider.profile_id)
    and private.driver_slot_free(rider.id, p_exclude)
    and exists (select from public.delivery_driver_pilot_access p
                 where p.driver_id = p_driver and p.service_area_id = p_area and p.status = 'active'
                   and (p.expires_at is null or p.expires_at > now()));
end $$;

-- ================= STATE CHANGES =================
create function private.courier_notify(p_event text, p_user uuid, p_job uuid, p_key text, p_expires interval default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_user is null then return; end if;
  perform public.enqueue_push(p_event => p_event, p_recipient_user_ids => array[p_user],
    p_idempotency_key => 'courier:' || p_job || ':' || p_event || ':' || p_key,
    p_route => '/courier/' || p_job, p_expires_in => p_expires);
end $$;

-- Mig 193's one writer of delivery_jobs.status. Same checks; it now also closes
-- the rider's assignment, frees the rider and tells the people involved, so no
-- caller can forget to.
create or replace function private.delivery_job_transition(
  p_job_id uuid, p_expected_status text, p_expected_version int, p_to_status text,
  p_actor_kind text, p_actor_user_id uuid, p_reason_code text, p_idempotency_key text
) returns void
language plpgsql security definer set search_path = private, public, pg_temp as $$
declare
  v_job public.delivery_jobs;
  v_unassign boolean := p_to_status in ('requested','pickup_failed','cancelled');
  v_done boolean := p_to_status in ('delivered','returned','handed_to_ops','lost','damaged','disposed');
begin
  select * into v_job from public.delivery_jobs where id = p_job_id for update;
  if v_job.id is null then
    raise exception 'JOB_NOT_FOUND' using errcode = 'check_violation';
  end if;

  if exists (select 1 from public.delivery_job_events
              where delivery_job_id = p_job_id and idempotency_key = p_idempotency_key) then
    return;
  end if;

  if v_job.status is distinct from p_expected_status
     or v_job.version is distinct from p_expected_version then
    raise exception 'STALE_JOB_STATE: at %/v% (expected %/v%)',
      v_job.status, v_job.version, p_expected_status, p_expected_version
      using errcode = 'check_violation';
  end if;
  if not exists (select 1 from private.delivery_job_transitions t
                  where t.from_status = v_job.status and t.to_status = p_to_status
                    and p_actor_kind = any (t.allowed_actor_kinds)) then
    raise exception 'TRANSITION_NOT_ALLOWED: % -> % as %',
      v_job.status, p_to_status, p_actor_kind using errcode = 'check_violation';
  end if;

  update public.delivery_jobs
     set status = p_to_status,
         version = version + 1,
         updated_at = now(),
         assigned_driver_id = case when v_unassign then null else assigned_driver_id end,
         -- A reopened pickup starts waiting for a rider again.
         requested_at      = case when p_to_status = 'requested' and (requested_at is null or v_job.status = 'pickup_failed')
                                  then now() else requested_at end,
         accepted_at       = case when p_to_status = 'accepted'        then now() else accepted_at end,
         arrived_pickup_at = case when p_to_status = 'arrived_pickup'  then now() else arrived_pickup_at end,
         picked_up_at      = case when p_to_status = 'picked_up'       then now() else picked_up_at end,
         delivered_at      = case when p_to_status = 'delivered'       then now() else delivered_at end,
         return_started_at = case when p_to_status = 'returning'       then coalesce(return_started_at, now()) else return_started_at end,
         returned_at       = case when p_to_status = 'returned'        then now() else returned_at end,
         cancelled_at      = case when p_to_status = 'cancelled'       then now() else cancelled_at end,
         completed_at      = case when p_to_status = 'completed'       then now() else completed_at end
   where id = p_job_id;

  insert into public.delivery_job_events
    (delivery_job_id, event_type, from_status, to_status, actor_kind,
     actor_user_id, reason_code, idempotency_key)
  values
    (p_job_id, 'status_change', v_job.status, p_to_status, p_actor_kind,
     p_actor_user_id, p_reason_code, p_idempotency_key);

  if v_unassign or v_done then
    update private.delivery_job_assignments
       set status = case when v_done then 'completed'
                         when status = 'offered' and p_reason_code in ('rejected','expired') then p_reason_code
                         else 'cancelled' end,
           responded_at = now()
     where delivery_job_id = p_job_id and status in ('offered','accepted');
    -- driver_availability_guard keeps on_job if food is live, or takes a rider
    -- who may no longer work offline.
    update public.drivers set status = 'online' where id = v_job.assigned_driver_id and status = 'on_job';
  end if;

  if v_unassign and v_job.assigned_driver_id is not null and p_actor_kind <> 'driver' then
    perform private.courier_notify('courier_cancelled_driver',
      (select profile_id from public.drivers where id = v_job.assigned_driver_id), p_job_id, v_job.version::text);
  end if;
  if p_to_status in ('accepted','picked_up','delivered')
     or (p_to_status = 'cancelled' and p_actor_kind <> 'requester') then
    perform private.courier_notify('courier_' || p_to_status, v_job.requester_user_id, p_job_id, v_job.version::text);
  elsif p_to_status in ('pickup_failed','returning','returned','custody_exception') then
    perform private.courier_notify('courier_problem', v_job.requester_user_id, p_job_id, v_job.version::text);
  end if;
end $$;

-- ================= WHO MAY BOOK, AND THE PRICE =================
create function private.courier_open_to(p_user uuid, p_cfg public.delivery_service_configs)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(
    p_cfg.intake_state = 'open'
    and exists (select from auth.users a join public.users u on u.id = a.id
                 where a.id = p_user and a.is_anonymous is false and a.deleted_at is null and u.is_blocked is false)
    and exists (select from public.delivery_pricing_versions v where v.id = p_cfg.pricing_version_id and v.status = 'active')
    and exists (select from public.delivery_parcel_policy_versions v
                 where v.id = p_cfg.parcel_policy_version_id and v.status = 'approved'
                   -- The provisional parcel terms may be used with invited
                   -- testers, never with the public.
                   and ((p_cfg.launch_stage = 'public' and v.terms_version !~ 'provisional')
                     or (p_cfg.launch_stage in ('customer_private','public')
                         and exists (select from public.delivery_customer_pilot_access p
                                      where p.user_id = p_user and p.service_area_id = p_cfg.service_area_id
                                        and p.status = 'active' and (p.expires_at is null or p.expires_at > now()))))),
    false)
$$;

-- What the app needs to draw the booking form, or {"available": false}.
create function public.courier_options()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare cfg public.delivery_service_configs; result jsonb;
begin
  select c.* into cfg from public.delivery_service_configs c
   where private.courier_open_to(auth.uid(), c) order by c.service_area_id limit 1;
  if not found then
    -- Open to everyone, but this visitor has no account yet.
    return jsonb_build_object('available', false, 'sign_in', exists (
      select from public.delivery_service_configs c join public.delivery_parcel_policy_versions v
        on v.id = c.parcel_policy_version_id and v.status = 'approved' and v.terms_version !~ 'provisional'
      where c.launch_stage = 'public' and c.intake_state = 'open'
        and not exists (select from auth.users a where a.id = auth.uid() and a.is_anonymous is false)));
  end if;
  select jsonb_build_object('available', true,
    'base_fee_egp', v.base_fee_egp, 'included_distance_m', v.included_distance_m,
    'per_started_km_egp', v.per_started_km_egp,
    'terms', (select t.terms from public.delivery_parcel_policy_versions t where t.id = cfg.parcel_policy_version_id),
    'categories', (select jsonb_agg(c.category order by c.category) from public.delivery_parcel_categories c
                    where c.policy_version_id = cfg.parcel_policy_version_id and c.is_allowed),
    'refused', (select jsonb_agg(c.category order by c.category) from public.delivery_parcel_categories c
                 where c.policy_version_id = cfg.parcel_policy_version_id and not c.is_allowed),
    'bands', (select jsonb_agg(jsonb_build_object('code', b.band_code, 'max_weight_kg', b.max_weight_kg,
                'max_value_egp', b.max_declared_value_egp) order by b.max_weight_kg)
                from public.delivery_parcel_bands b where b.policy_version_id = cfg.parcel_policy_version_id),
    'rider_free', exists (select from public.drivers d
                 join public.delivery_driver_pilot_access p on p.driver_id = d.id and p.service_area_id = cfg.service_area_id
                  and p.status = 'active' and (p.expires_at is null or p.expires_at > now())
                where d.status = 'online' and private.driver_can_work(d.profile_id) and private.driver_slot_free(d.id, null)))
    into result from public.delivery_pricing_versions v where v.id = cfg.pricing_version_id;
  return result;
end $$;

-- Mig 192's quote arithmetic, shared by the operator and the customer call.
create function private.courier_quote(
  p_kind text, p_pickup_lat double precision, p_pickup_lng double precision,
  p_dropoff_lat double precision, p_dropoff_lng double precision, p_category text, p_band text,
  p_package_count int, p_value_egp int, p_fragile boolean, p_key text)
returns table (quote_id uuid, price_egp int, billable_distance_m int, expires_at timestamptz)
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  v_pickup geography; v_dropoff geography;
  v_sa uuid; v_cfg public.delivery_service_configs;
  v_pricing public.delivery_pricing_versions;
  v_band public.delivery_parcel_bands;
  v_policy public.delivery_parcel_policy_versions;
  v_dist int; v_billable int; v_km int;
begin
  -- Finite, in-range coordinates or nothing. NaN/inf fail the between checks.
  if p_pickup_lat is null or p_pickup_lng is null or p_dropoff_lat is null or p_dropoff_lng is null
     or p_pickup_lat not between -90 and 90 or p_dropoff_lat not between -90 and 90
     or p_pickup_lng not between -180 and 180 or p_dropoff_lng not between -180 and 180 then
    raise exception 'INVALID_COORDINATES' using errcode = 'check_violation';
  end if;
  v_pickup := st_setsrid(st_makepoint(p_pickup_lng, p_pickup_lat), 4326)::geography;
  v_dropoff := st_setsrid(st_makepoint(p_dropoff_lng, p_dropoff_lat), 4326)::geography;

  -- Both endpoints in the SAME active service area — fail closed on either.
  v_sa := public.resolve_service_area(v_pickup);
  if v_sa is null or v_sa is distinct from public.resolve_service_area(v_dropoff) then
    raise exception 'OUT_OF_SERVICE_AREA' using errcode = 'check_violation';
  end if;

  select * into v_cfg from public.delivery_service_configs where service_area_id = v_sa;
  if v_cfg.service_area_id is null or v_cfg.launch_stage = 'disabled' or v_cfg.intake_state <> 'open'
     or (p_kind = 'customer' and not private.courier_open_to(auth.uid(), v_cfg)) then
    raise exception 'DELIVERY_NOT_AVAILABLE' using errcode = 'check_violation';
  end if;

  select * into v_pricing from public.delivery_pricing_versions
   where id = v_cfg.pricing_version_id and status = 'active';
  select * into v_policy from public.delivery_parcel_policy_versions
   where id = v_cfg.parcel_policy_version_id and status = 'approved';
  if v_pricing.id is null or v_policy.id is null then
    raise exception 'DELIVERY_NOT_CONFIGURED' using errcode = 'check_violation';
  end if;

  -- Category must be explicitly allowed; band must exist; value inside band.
  if not exists (select 1 from public.delivery_parcel_categories
                  where policy_version_id = v_policy.id and category = p_category and is_allowed) then
    raise exception 'PARCEL_CATEGORY_NOT_ALLOWED' using errcode = 'check_violation';
  end if;
  select * into v_band from public.delivery_parcel_bands
   where policy_version_id = v_policy.id and band_code = p_band;
  if v_band.policy_version_id is null then
    raise exception 'PARCEL_BAND_UNKNOWN' using errcode = 'check_violation';
  end if;
  if p_value_egp is null or p_value_egp < 0 or p_value_egp > v_band.max_declared_value_egp then
    raise exception 'DECLARED_VALUE_OUT_OF_BAND' using errcode = 'check_violation';
  end if;
  if p_package_count is null or p_package_count <> 1 then
    raise exception 'ONE_PARCEL_ONLY' using errcode = 'check_violation';
  end if;

  -- Conservative estimated route: straight line x multiplier, per STARTED km
  -- beyond the included distance. Server math only; nothing client-supplied.
  v_dist := round(st_distance(v_pickup, v_dropoff))::int;
  v_billable := ceil(v_dist * v_pricing.distance_multiplier)::int;
  v_km := ceil(greatest(0, v_billable - v_pricing.included_distance_m) / 1000.0)::int;

  insert into private.delivery_quotes
    (requester_kind, created_by_user_id, idempotency_key, pickup_point, dropoff_point,
     service_area_id, straight_line_distance_m, billable_distance_m,
     parcel_category, parcel_band_code, package_count, declared_value_egp, fragile,
     prohibited_goods_version, terms_version, price_egp, driver_earning_egp,
     pricing_version_id, parcel_policy_version_id, expires_at)
  values
    (p_kind, auth.uid(), p_key, v_pickup, v_dropoff, v_sa, v_dist, v_billable,
     p_category, p_band, 1, p_value_egp, coalesce(p_fragile, false),
     v_policy.prohibited_goods_version, v_policy.terms_version,
     least(greatest(v_pricing.base_fee_egp + v_pricing.per_started_km_egp * v_km, v_pricing.min_fee_egp), v_pricing.max_fee_egp),
     v_pricing.driver_base_earning_egp + v_pricing.driver_per_started_km_egp * v_km,
     v_pricing.id, v_policy.id, clock_timestamp() + make_interval(secs => v_cfg.quote_ttl_seconds))
  on conflict (created_by_user_id, idempotency_key) do nothing;

  -- Idempotent replay returns the original quote unchanged.
  return query select q.id, q.price_egp, q.billable_distance_m, q.expires_at
    from private.delivery_quotes q
   where q.created_by_user_id = auth.uid() and q.idempotency_key = p_key and q.requester_kind = p_kind;
end $$;

create or replace function public.quote_delivery_job(
  p_pickup_lat double precision, p_pickup_lng double precision,
  p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_parcel_category text, p_parcel_band_code text, p_package_count int,
  p_declared_value_egp int, p_fragile boolean, p_idempotency_key text)
returns table (quote_id uuid, price_egp int, billable_distance_m int, expires_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not public.i_have_platform_capability('delivery_dispatch') then
    raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation';
  end if;
  return query select * from private.courier_quote('internal', p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng,
    p_parcel_category, p_parcel_band_code, p_package_count, p_declared_value_egp, p_fragile, p_idempotency_key);
end $$;

create function public.quote_my_courier(
  p_pickup_lat double precision, p_pickup_lng double precision,
  p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_category text, p_band text, p_value_egp int, p_fragile boolean, p_request_id uuid)
returns table (quote_id uuid, price_egp int, billable_distance_m int, expires_at timestamptz)
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED' using errcode = 'check_violation'; end if;
  if p_request_id is null then raise exception 'REQUEST_ID_REQUIRED' using errcode = 'check_violation'; end if;
  if (select count(*) from private.delivery_quotes q
       where q.created_by_user_id = auth.uid() and q.created_at > now() - interval '1 hour') >= 60 then
    raise exception 'TOO_MANY_QUOTES' using errcode = 'check_violation';
  end if;
  return query select * from private.courier_quote('customer', p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng,
    p_category, p_band, 1, p_value_egp, p_fragile, p_request_id::text);
end $$;

-- ================= BOOKING =================
create function private.courier_add_contact(p_job uuid, p_kind text, p_point public.geography, p_contact jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_name text := left(btrim(p_contact ->> 'name'), 80);
  v_address text := left(btrim(p_contact ->> 'address'), 300);
  v_phone text := regexp_replace(coalesce(p_contact ->> 'phone', ''), '[^0-9+]', '', 'g');
begin
  if coalesce(v_name, '') = '' or coalesce(v_address, '') = '' then
    raise exception 'CONTACT_REQUIRED' using errcode = 'check_violation';
  end if;
  if v_phone !~ '^\+?[0-9]{8,15}$' then
    raise exception 'INVALID_CONTACT_PHONE' using errcode = 'check_violation';
  end if;
  insert into private.delivery_job_endpoints
    (delivery_job_id, contact_kind, point, address_ciphertext, contact_name_ciphertext,
     phone_e164_ciphertext, phone_last4, notes_ciphertext)
  values (p_job, p_kind, p_point, private.delivery_encrypt(v_address), private.delivery_encrypt(v_name),
     private.delivery_encrypt(v_phone), right(v_phone, 4),
     private.delivery_encrypt(nullif(left(btrim(p_contact ->> 'notes'), 300), '')));
end $$;

create function public.book_my_courier(
  p_quote_id uuid, p_pickup jsonb, p_dropoff jsonb, p_description text, p_accept_terms boolean, p_request_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_quote private.delivery_quotes; v_cfg public.delivery_service_configs;
  v_job uuid; v_ref text;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED' using errcode = 'check_violation'; end if;
  if p_request_id is null then raise exception 'REQUEST_ID_REQUIRED' using errcode = 'check_violation'; end if;
  -- One booking at a time per customer, so the open-parcel limit holds.
  perform 1 from public.users where id = v_user for update;
  select id into v_job from public.delivery_jobs
   where requester_scope_key = v_user::text and idempotency_key = p_request_id::text;
  if found then return v_job; end if;

  if p_accept_terms is not true then raise exception 'TERMS_REQUIRED' using errcode = 'check_violation'; end if;
  select * into v_quote from private.delivery_quotes where id = p_quote_id for update;
  if v_quote.id is null or v_quote.created_by_user_id <> v_user or v_quote.requester_kind <> 'customer' then
    raise exception 'QUOTE_NOT_FOUND' using errcode = 'check_violation';
  end if;
  if v_quote.consumed_at is not null then raise exception 'QUOTE_ALREADY_CONSUMED' using errcode = 'check_violation'; end if;
  if v_quote.expires_at <= clock_timestamp() then raise exception 'QUOTE_EXPIRED' using errcode = 'check_violation'; end if;
  select * into v_cfg from public.delivery_service_configs where service_area_id = v_quote.service_area_id;
  if not private.courier_open_to(v_user, v_cfg) then
    raise exception 'DELIVERY_NOT_AVAILABLE' using errcode = 'check_violation';
  end if;
  if (select count(*) from public.delivery_jobs j where j.requester_user_id = v_user
        and j.status not in ('delivered','returned','cancelled','completed','lost','damaged','disposed','handed_to_ops')) >= 2 then
    raise exception 'TOO_MANY_OPEN_PARCELS' using errcode = 'check_violation';
  end if;

  update private.delivery_quotes set consumed_at = now() where id = p_quote_id;
  v_ref := 'DJ-' || upper(left(replace(gen_random_uuid()::text, '-', ''), 6));
  insert into public.delivery_jobs
    (public_reference, requester_kind, requester_user_id, created_by_user_id, requester_scope_key, quote_id,
     idempotency_key, parcel_category, parcel_band_code, package_count, declared_value_egp, fragile,
     prohibited_goods_version, terms_version, terms_accepted_at, service_area_id,
     quoted_fee_egp, quoted_driver_earning_egp, pricing_version_id, payment_method, requested_at)
  values
    (v_ref, 'customer', v_user, v_user, v_user::text, p_quote_id, p_request_id::text,
     v_quote.parcel_category, v_quote.parcel_band_code, 1, v_quote.declared_value_egp, v_quote.fragile,
     v_quote.prohibited_goods_version, v_quote.terms_version, now(), v_quote.service_area_id,
     v_quote.price_egp, v_quote.driver_earning_egp, v_quote.pricing_version_id, 'cash', now())
  returning id into v_job;
  perform private.courier_add_contact(v_job, 'pickup', v_quote.pickup_point, p_pickup);
  perform private.courier_add_contact(v_job, 'dropoff', v_quote.dropoff_point, p_dropoff);
  if nullif(btrim(p_description), '') is not null then
    insert into private.delivery_job_parcel_details (delivery_job_id, description_ciphertext)
    values (v_job, private.delivery_encrypt(left(btrim(p_description), 200)));
  end if;
  insert into public.delivery_job_events
    (delivery_job_id, event_type, to_status, actor_kind, actor_user_id, idempotency_key)
  values (v_job, 'created', 'requested', 'requester', v_user, 'create:' || p_request_id);
  perform private.feed('📮 New parcel ' || v_ref || ': EGP ' || v_quote.price_egp || ', waiting for a rider', '/courier/', true);
  return v_job;
end $$;

-- ================= READS =================
create function private.courier_contact(p_job uuid, p_kind text)
returns jsonb language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select jsonb_build_object('name', private.delivery_decrypt(e.contact_name_ciphertext),
    'phone', private.delivery_decrypt(e.phone_e164_ciphertext),
    'address', private.delivery_decrypt(e.address_ciphertext),
    'notes', private.delivery_decrypt(e.notes_ciphertext),
    'lat', st_y(e.point::geometry), 'lng', st_x(e.point::geometry))
  from private.delivery_job_endpoints e where e.delivery_job_id = p_job and e.contact_kind = p_kind
$$;

-- The sender's parcels, newest first. One parcel in full when p_job_id is given.
create function public.my_courier_jobs(p_job_id uuid default null)
returns jsonb language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select coalesce(jsonb_agg(to_jsonb(x) - 'sort' order by x.sort desc), '[]'::jsonb) from (
    select j.created_at as sort, j.id, j.public_reference as reference, j.status, j.version, j.created_at,
      j.quoted_fee_egp as fee_egp, j.parcel_category as category, j.parcel_band_code as band, j.fragile,
      j.cash_collected_at is not null as cash_paid, j.delivered_at, j.returned_at, j.cancelled_at,
      private.delivery_decrypt(e.contact_name_ciphertext) as to_name,
      private.delivery_decrypt(e.address_ciphertext) as to_address,
      case when p_job_id is not null then jsonb_build_object(
        'pickup', private.courier_contact(j.id, 'pickup'),
        'dropoff', private.courier_contact(j.id, 'dropoff'),
        'description', (select private.delivery_decrypt(p.description_ciphertext)
                          from private.delivery_job_parcel_details p where p.delivery_job_id = j.id),
        -- Each code only while it is the next one needed.
        'pickup_code', case when j.status in ('accepted','arrived_pickup')
          then (select private.delivery_decrypt(c.pickup_ciphertext) from private.delivery_job_codes c where c.delivery_job_id = j.id) end,
        'delivery_code', case when j.status in ('requested','offered','accepted','arrived_pickup','pickup_verified','picked_up','out_for_delivery')
          then (select private.delivery_decrypt(c.delivery_ciphertext) from private.delivery_job_codes c where c.delivery_job_id = j.id) end,
        'return_code', case when j.status = 'returning'
          then (select private.delivery_decrypt(c.return_ciphertext) from private.delivery_job_codes c where c.delivery_job_id = j.id) end,
        'rider', (select jsonb_build_object('name', d.name, 'phone', d.phone, 'vehicle', d.vehicle, 'plate', d.plate,
            'lat', case when d.last_ping_at > now() - interval '5 minutes' then st_y(d.current_geo::geometry) end,
            'lng', case when d.last_ping_at > now() - interval '5 minutes' then st_x(d.current_geo::geometry) end)
          from public.drivers d where d.id = j.assigned_driver_id
            and j.status in ('accepted','arrived_pickup','pickup_verified','picked_up','out_for_delivery','delivery_failed','returning'))
      ) end as detail
    from public.delivery_jobs j
    left join private.delivery_job_endpoints e on e.delivery_job_id = j.id and e.contact_kind = 'dropoff'
    where j.requester_user_id = auth.uid() and (p_job_id is null or j.id = p_job_id)
    order by j.created_at desc limit 20
  ) x
$$;

-- The rider's open offers (no names or addresses yet) and accepted parcel.
create function public.my_courier_work()
returns jsonb language sql stable security definer set search_path = public, extensions, pg_temp as $$
  select jsonb_build_object(
    'allowed', exists (select from public.delivery_driver_pilot_access p where p.driver_id = d.id and p.status = 'active'
        and (p.expires_at is null or p.expires_at > now()))
      or exists (select from private.delivery_job_assignments a where a.driver_id = d.id and a.status = 'accepted'),
    'offers', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'expires_at', a.expires_at,
        'earn_egp', j.quoted_driver_earning_egp, 'collect_egp', case when j.payment_method = 'cash' then j.quoted_fee_egp else 0 end,
        'category', j.parcel_category, 'band', j.parcel_band_code, 'fragile', j.fragile,
        'to_pickup_m', round(st_distance(d.current_geo, p.point))::int, 'trip_m', round(st_distance(p.point, q.point))::int))
      from private.delivery_job_assignments a join public.delivery_jobs j on j.id = a.delivery_job_id
      join private.delivery_job_endpoints p on p.delivery_job_id = j.id and p.contact_kind = 'pickup'
      join private.delivery_job_endpoints q on q.delivery_job_id = j.id and q.contact_kind = 'dropoff'
      where a.driver_id = d.id and a.status = 'offered' and a.expires_at > now()), '[]'::jsonb),
    'job', (select jsonb_build_object('id', j.id, 'reference', j.public_reference, 'status', j.status,
        'earn_egp', j.quoted_driver_earning_egp, 'collect_egp', case when j.payment_method = 'cash' then j.quoted_fee_egp else 0 end,
        'category', j.parcel_category, 'band', j.parcel_band_code, 'fragile', j.fragile,
        'description', (select private.delivery_decrypt(x.description_ciphertext)
                          from private.delivery_job_parcel_details x where x.delivery_job_id = j.id),
        'pickup', private.courier_contact(j.id, 'pickup'), 'dropoff', private.courier_contact(j.id, 'dropoff'))
      from private.delivery_job_assignments a join public.delivery_jobs j on j.id = a.delivery_job_id
      where a.driver_id = d.id and a.status = 'accepted' limit 1),
    'week', (select jsonb_build_object('count', count(*), 'earned_egp', coalesce(sum(c.earning_egp), 0))
      from private.courier_earnings c where c.driver_id = d.id
        and c.finished_at >= (private.cairo_sunday(now())::timestamp at time zone 'Africa/Cairo')))
  from public.drivers d where d.profile_id = auth.uid()
$$;

-- ================= OFFERS =================
create function private.courier_offer(p_job uuid, p_driver uuid, p_by uuid, p_key text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_job public.delivery_jobs; v_ttl int; v_id uuid;
begin
  select * into v_job from public.delivery_jobs where id = p_job for update;
  if v_job.id is null then raise exception 'JOB_NOT_FOUND' using errcode = 'check_violation'; end if;
  if exists (select from public.delivery_job_events where delivery_job_id = p_job and idempotency_key = p_key) then return; end if;
  if v_job.status <> 'requested' then raise exception 'JOB_NOT_WAITING' using errcode = 'check_violation'; end if;
  if not private.courier_driver_ready(p_driver, v_job.service_area_id, null) then
    raise exception 'DRIVER_NOT_ELIGIBLE' using errcode = 'check_violation';
  end if;
  select offer_ttl_seconds into v_ttl from public.delivery_service_configs where service_area_id = v_job.service_area_id;
  perform private.delivery_job_transition(p_job, 'requested', v_job.version, 'offered',
    case when p_by is null then 'system' else 'dispatcher' end, p_by, null, p_key);
  insert into private.delivery_job_assignments (delivery_job_id, driver_id, assigned_by, expires_at)
  values (p_job, p_driver, p_by, clock_timestamp() + make_interval(secs => coalesce(v_ttl, 60))) returning id into v_id;
  perform private.courier_notify('courier_offer', (select profile_id from public.drivers where id = p_driver),
    p_job, v_id::text, interval '2 minutes');
end $$;

create function public.respond_courier_offer(p_offer_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_offer private.delivery_job_assignments; v_job public.delivery_jobs;
begin
  if auth.uid() is null or p_accept is null then raise exception 'INVALID_OFFER_RESPONSE' using errcode = 'check_violation'; end if;
  select a.* into v_offer from private.delivery_job_assignments a join public.drivers d on d.id = a.driver_id
   where a.id = p_offer_id and d.profile_id = auth.uid();
  if not found then raise exception 'NOT_YOUR_OFFER' using errcode = 'check_violation'; end if;
  select * into strict v_job from public.delivery_jobs where id = v_offer.delivery_job_id for update;
  select * into strict v_offer from private.delivery_job_assignments where id = p_offer_id for update;
  -- The first acknowledgement may have been lost.
  if (p_accept and v_offer.status in ('accepted','completed')) or (not p_accept and v_offer.status = 'rejected') then return; end if;
  if v_offer.status <> 'offered' then raise exception 'OFFER_CHANGED' using errcode = 'check_violation'; end if;
  if v_offer.expires_at <= clock_timestamp() then raise exception 'OFFER_EXPIRED' using errcode = 'check_violation'; end if;
  if not p_accept then
    perform private.delivery_job_transition(v_job.id, 'offered', v_job.version, 'requested', 'driver', auth.uid(),
      'rejected', 'reject:' || p_offer_id);
    return;
  end if;
  if not private.courier_driver_ready(v_offer.driver_id, v_job.service_area_id, p_offer_id) then
    raise exception 'DRIVER_NOT_ELIGIBLE' using errcode = 'check_violation';
  end if;
  update private.delivery_job_assignments set status = 'accepted', responded_at = now() where id = p_offer_id;
  update public.delivery_jobs set assigned_driver_id = v_offer.driver_id where id = v_job.id;
  update public.drivers set status = 'on_job' where id = v_offer.driver_id;
  perform private.delivery_job_transition(v_job.id, 'offered', v_job.version, 'accepted', 'driver', auth.uid(),
    null, 'accept:' || p_offer_id);
end $$;

-- ================= THE RIDER'S STEPS =================
-- Returns {"ok": true} or {"ok": false, "error": ...}. A wrong code is an answer,
-- not an exception, because an exception would undo the attempt count.
create function public.courier_rider_step(
  p_job_id uuid, p_step text, p_code text default null, p_cash_egp int default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.delivery_jobs; v_driver uuid; v_max int; v_wrong int; v_expected text;
  v_key text; v_reason text := left(btrim(p_reason), 60);
begin
  select d.id into v_driver from public.drivers d where d.profile_id = auth.uid();
  select * into v_job from public.delivery_jobs where id = p_job_id for update;
  if v_driver is null or v_job.assigned_driver_id is distinct from v_driver then
    raise exception 'NOT_YOUR_PARCEL' using errcode = 'check_violation';
  end if;
  -- A repeated tap after a lost answer.
  if (p_step = 'arrived' and v_job.status in ('arrived_pickup','out_for_delivery'))
     or (p_step = 'collect' and v_job.status = 'out_for_delivery')
     or (p_step = 'deliver' and v_job.status = 'delivered')
     or (p_step = 'cannot_deliver' and v_job.status = 'returning')
     or (p_step = 'returned' and v_job.status = 'returned') then
    return jsonb_build_object('ok', true);
  end if;
  if p_step is null or v_job.status is distinct from (case p_step when 'arrived' then 'accepted' when 'collect' then 'arrived_pickup'
       when 'deliver' then 'out_for_delivery' when 'cannot_deliver' then 'out_for_delivery' when 'returned' then 'returning'
       when 'cannot_collect' then case when v_job.status in ('accepted','arrived_pickup') then v_job.status end end) then
    raise exception 'STEP_NOT_AVAILABLE' using errcode = 'check_violation';
  end if;
  if p_step in ('cannot_collect','cannot_deliver') and coalesce(length(v_reason), 0) < 3 then
    raise exception 'REASON_REQUIRED' using errcode = 'check_violation';
  end if;
  if p_step = 'collect' and v_job.payment_method = 'cash' and p_cash_egp is distinct from v_job.quoted_fee_egp then
    raise exception 'CASH_AMOUNT_MISMATCH' using errcode = 'check_violation';
  end if;

  if p_step in ('collect','deliver','returned') then
    select c.wrong_attempts, private.delivery_decrypt(case p_step when 'collect' then c.pickup_ciphertext
             when 'deliver' then c.delivery_ciphertext else c.return_ciphertext end)
      into strict v_wrong, v_expected from private.delivery_job_codes c where c.delivery_job_id = p_job_id for update;
    select otp_max_attempts into strict v_max from public.delivery_service_configs where service_area_id = v_job.service_area_id;
    if v_wrong >= v_max then return jsonb_build_object('ok', false, 'error', 'CODE_LOCKED'); end if;
    if p_code is distinct from v_expected then
      update private.delivery_job_codes set wrong_attempts = wrong_attempts + 1 where delivery_job_id = p_job_id;
      if v_wrong + 1 >= v_max then
        perform private.feed('📮 Parcel ' || v_job.public_reference || ': wrong code too many times, the rider needs the team', '/courier/', true);
        return jsonb_build_object('ok', false, 'error', 'CODE_LOCKED');
      end if;
      return jsonb_build_object('ok', false, 'error', 'WRONG_CODE', 'attempts_left', v_max - v_wrong - 1);
    end if;
    update private.delivery_job_codes set wrong_attempts = 0 where delivery_job_id = p_job_id;
  end if;

  v_key := p_step || ':v' || v_job.version;
  if p_step = 'arrived' then
    perform private.delivery_job_transition(p_job_id, 'accepted', v_job.version, 'arrived_pickup', 'driver', auth.uid(), null, v_key);
  elsif p_step = 'collect' then
    if v_job.payment_method = 'cash' then
      insert into public.driver_cash_ledger (driver_id, delta_egp, reason, note, actor_id)
      values (v_driver, v_job.quoted_fee_egp, 'cod_collected', 'Parcel ' || v_job.public_reference, auth.uid());
      update public.delivery_jobs set cash_collected_at = now() where id = p_job_id;
    end if;
    perform private.delivery_job_transition(p_job_id, 'arrived_pickup', v_job.version, 'pickup_verified', 'driver', auth.uid(), null, v_key || ':a');
    perform private.delivery_job_transition(p_job_id, 'pickup_verified', v_job.version + 1, 'picked_up', 'driver', auth.uid(), null, v_key || ':b');
    perform private.delivery_job_transition(p_job_id, 'picked_up', v_job.version + 2, 'out_for_delivery', 'driver', auth.uid(), null, v_key || ':c');
  elsif p_step = 'deliver' then
    perform private.delivery_job_transition(p_job_id, 'out_for_delivery', v_job.version, 'delivered', 'driver', auth.uid(), null, v_key);
  elsif p_step = 'cannot_collect' then
    perform private.delivery_job_transition(p_job_id, v_job.status, v_job.version, 'pickup_failed', 'driver', auth.uid(), v_reason, v_key);
    perform private.feed('📮 Parcel ' || v_job.public_reference || ': rider could not collect it', '/courier/', true);
  elsif p_step = 'cannot_deliver' then
    perform private.delivery_job_transition(p_job_id, 'out_for_delivery', v_job.version, 'delivery_failed', 'driver', auth.uid(), v_reason, v_key || ':a');
    perform private.delivery_job_transition(p_job_id, 'delivery_failed', v_job.version + 1, 'returning', 'driver', auth.uid(), v_reason, v_key || ':b');
    perform private.feed('📮 Parcel ' || v_job.public_reference || ': could not be delivered, going back to the sender', '/courier/', true);
  else
    perform private.delivery_job_transition(p_job_id, 'returning', v_job.version, 'returned', 'driver', auth.uid(), null, v_key);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ================= THE TEAM =================
create function private.require_courier_operator(p_capability text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_delivery_admin();          -- admin, signed in with two steps
  if not public.i_have_platform_capability(p_capability) then
    raise exception 'COURIER_ACCESS_REQUIRED' using errcode = 'check_violation';
  end if;
end $$;

create function public.admin_courier_board()
returns jsonb language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare result jsonb;
begin
  perform private.require_courier_operator('delivery_dispatch');
  select jsonb_build_object(
    'service', (select jsonb_build_object('area_id', c.service_area_id, 'stage', c.launch_stage, 'intake', c.intake_state,
        'auto_offer', c.auto_offer, 'terms_version', t.terms_version,
        'base_fee_egp', v.base_fee_egp, 'included_distance_m', v.included_distance_m, 'per_started_km_egp', v.per_started_km_egp,
        'min_fee_egp', v.min_fee_egp, 'max_fee_egp', v.max_fee_egp,
        'driver_base_earning_egp', v.driver_base_earning_egp, 'driver_per_started_km_egp', v.driver_per_started_km_egp,
        'testers', (select count(*) from public.delivery_customer_pilot_access p where p.service_area_id = c.service_area_id
                      and p.status = 'active' and (p.expires_at is null or p.expires_at > now())))
      from public.delivery_service_configs c
      left join public.delivery_pricing_versions v on v.id = c.pricing_version_id
      left join public.delivery_parcel_policy_versions t on t.id = c.parcel_policy_version_id
      order by c.service_area_id limit 1),
    'riders', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'status', d.status,
        'allowed', exists (select from public.delivery_driver_pilot_access p where p.driver_id = d.id and p.status = 'active'
                            and (p.expires_at is null or p.expires_at > now())),
        'free', d.status = 'online' and private.driver_can_work(d.profile_id) and private.driver_slot_free(d.id, null)) order by d.name)
      from public.drivers d where d.is_active and d.is_verified), '[]'::jsonb),
    'jobs', coalesce((select jsonb_agg(to_jsonb(x) order by x.closed, x.created_at desc) from (
      select j.id, j.public_reference as reference, j.status, j.version, j.created_at, j.updated_at,
        j.requester_kind as kind, j.parcel_category as category, j.parcel_band_code as band, j.fragile,
        j.declared_value_egp as value_egp, j.quoted_fee_egp as fee_egp, j.quoted_driver_earning_egp as earn_egp,
        j.cash_collected_at is not null as cash_paid, d.name as rider,
        exists (select from public.delivery_job_events e where e.delivery_job_id = j.id and e.event_type = 'paid_back') as paid_back,
        private.courier_contact(j.id, 'pickup') as pickup, private.courier_contact(j.id, 'dropoff') as dropoff,
        (select jsonb_agg(jsonb_build_object('status', coalesce(e.to_status, e.event_type), 'by', e.actor_kind,
            'reason', e.reason_code, 'at', e.occurred_at) order by e.occurred_at)
           from public.delivery_job_events e where e.delivery_job_id = j.id) as events,
        j.closed
      from (select *, status in ('delivered','returned','cancelled','completed','lost','damaged','disposed','handed_to_ops') as closed
              from public.delivery_jobs) j
      left join private.delivery_job_assignments a on a.delivery_job_id = j.id and a.status in ('offered','accepted','completed')
      left join public.drivers d on d.id = a.driver_id
      order by j.closed, j.created_at desc limit 50) x), '[]'::jsonb))
  into result;
  return result;
end $$;

create function public.admin_offer_courier(p_job_id uuid, p_driver_id uuid, p_request_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_courier_operator('delivery_dispatch');
  perform private.courier_offer(p_job_id, p_driver_id, auth.uid(), 'offer:' || p_request_id);
end $$;

create function public.admin_courier_step(p_job_id uuid, p_expected_version int, p_step text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_job public.delivery_jobs; v_reason text := left(btrim(p_reason), 60); v_from text; v_path text[]; v_to text;
  v_actor text := 'dispatcher'; v_version int;
begin
  perform private.require_courier_operator('delivery_dispatch');
  if coalesce(length(v_reason), 0) < 3 then raise exception 'REASON_REQUIRED' using errcode = 'check_violation'; end if;
  select * into v_job from public.delivery_jobs where id = p_job_id for update;
  if v_job.id is null then raise exception 'JOB_NOT_FOUND' using errcode = 'check_violation'; end if;
  if v_job.version is distinct from p_expected_version then
    raise exception 'STALE_JOB_STATE' using errcode = 'check_violation';
  end if;
  v_from := v_job.status;
  if p_step = 'reset_code' then
    update private.delivery_job_codes set wrong_attempts = 0 where delivery_job_id = p_job_id;
    insert into public.delivery_job_events (delivery_job_id, event_type, actor_kind, actor_user_id, reason_code, idempotency_key)
    values (p_job_id, 'code_reset', 'dispatcher', auth.uid(), v_reason, 'reset:' || gen_random_uuid());
    return;
  end if;
  -- The money goes back outside the app. This records it, once per parcel.
  if p_step = 'paid_back' then
    if v_from not in ('lost','damaged','delivered','returned') then
      raise exception 'STEP_NOT_AVAILABLE' using errcode = 'check_violation';
    end if;
    insert into public.delivery_job_events (delivery_job_id, event_type, actor_kind, actor_user_id, reason_code, metadata, idempotency_key)
    values (p_job_id, 'paid_back', 'dispatcher', auth.uid(), v_reason, jsonb_build_object('amount_egp', v_job.declared_value_egp), 'paid_back')
    on conflict (delivery_job_id, idempotency_key) do nothing;
    return;
  end if;
  v_path := case
    when p_step = 'withdraw' and v_from = 'offered' then array['requested']
    when p_step = 'reopen' and v_from = 'pickup_failed' then array['requested']
    when p_step = 'reopen' and v_from in ('accepted','arrived_pickup') then array['pickup_failed','requested']
    when p_step = 'cancel' and v_from in ('requested','offered','accepted','pickup_failed') then array['cancelled']
    when p_step = 'cancel' and v_from = 'arrived_pickup' then array['pickup_failed','cancelled']
    when p_step = 'send_back' and v_from = 'out_for_delivery' then array['delivery_failed','returning']
    when p_step in ('confirm_delivered') and v_from = 'out_for_delivery' then array['delivered']
    when p_step in ('confirm_returned') and v_from = 'returning' then array['returned']
    when p_step in ('lost','damaged','handed_to_ops') and v_from = 'out_for_delivery'
      then array['delivery_recovery_required','custody_exception', p_step]
    when p_step in ('lost','damaged','handed_to_ops') and v_from = 'returning' then array['custody_exception', p_step]
  end;
  if v_path is null then raise exception 'STEP_NOT_AVAILABLE' using errcode = 'check_violation'; end if;
  if p_step in ('confirm_delivered','confirm_returned') then v_actor := 'system';
  elsif p_step in ('lost','damaged','handed_to_ops') then v_actor := 'support'; end if;
  v_version := v_job.version;
  foreach v_to in array v_path loop
    perform private.delivery_job_transition(p_job_id, v_from, v_version, v_to, v_actor, auth.uid(), v_reason,
      'admin:' || p_step || ':v' || v_version);
    v_from := v_to; v_version := v_version + 1;
  end loop;
end $$;

-- A new price is a new version; jobs keep the price they were booked at.
create function public.admin_set_courier_prices(
  p_area_id uuid, p_base int, p_included_m int, p_per_km int, p_min int, p_max int,
  p_driver_base int, p_driver_per_km int, p_auto_offer boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_old public.delivery_pricing_versions; v_cfg public.delivery_service_configs; v_new uuid;
begin
  perform private.require_courier_operator('delivery_config');
  if coalesce(length(btrim(p_reason)), 0) < 3 then raise exception 'REASON_REQUIRED' using errcode = 'check_violation'; end if;
  if p_auto_offer is null then raise exception 'INVALID_SETTINGS' using errcode = 'check_violation'; end if;
  select * into v_cfg from public.delivery_service_configs where service_area_id = p_area_id for update;
  if not found then raise exception 'CONFIG_NOT_FOUND' using errcode = 'check_violation'; end if;
  select * into v_old from public.delivery_pricing_versions where id = v_cfg.pricing_version_id;
  if (v_old.base_fee_egp, v_old.included_distance_m, v_old.per_started_km_egp, v_old.min_fee_egp, v_old.max_fee_egp,
      v_old.driver_base_earning_egp, v_old.driver_per_started_km_egp)
     is distinct from (p_base, p_included_m, p_per_km, p_min, p_max, p_driver_base, p_driver_per_km) then
    update public.delivery_pricing_versions set status = 'retired', retired_at = now()
     where service_area_id = p_area_id and status = 'active';
    insert into public.delivery_pricing_versions
      (service_area_id, base_fee_egp, included_distance_m, per_started_km_egp, distance_multiplier,
       driver_base_earning_egp, driver_per_started_km_egp, min_fee_egp, max_fee_egp, status, approved_by, active_from)
    values (p_area_id, p_base, p_included_m, p_per_km, coalesce(v_old.distance_multiplier, 1.30),
       p_driver_base, p_driver_per_km, p_min, p_max, 'active', auth.uid(), now()) returning id into v_new;
  end if;
  update public.delivery_service_configs
     set pricing_version_id = coalesce(v_new, pricing_version_id), auto_offer = p_auto_offer,
         updated_by = auth.uid(), updated_at = now()
   where service_area_id = p_area_id;
  insert into private.delivery_access_events (subject_kind, subject_id, capability_or_stage, action, actor_user_id, reason)
  values ('config', p_area_id, 'prices', 'config_changed', auth.uid(), btrim(p_reason));
end $$;

-- ================= THE SWEEP =================
create function private.courier_sweep()
returns void language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare j record; v_driver uuid;
begin
  for j in select d.id, d.version from public.delivery_jobs d
            where d.status = 'offered' and not exists (select from private.delivery_job_assignments a
              where a.delivery_job_id = d.id and a.status = 'offered' and a.expires_at > clock_timestamp())
            order by d.id for update skip locked loop
    perform private.delivery_job_transition(j.id, 'offered', j.version, 'requested', 'system', null, 'expired', 'expire:v' || j.version);
  end loop;

  for j in select d.id, d.version, d.public_reference from public.delivery_jobs d
            join public.delivery_service_configs c on c.service_area_id = d.service_area_id
            where d.status = 'requested' and d.requested_at < now() - make_interval(mins => c.request_ttl_minutes)
            order by d.id for update of d skip locked loop
    perform private.delivery_job_transition(j.id, 'requested', j.version, 'cancelled', 'system', null, 'no_rider', 'no_rider:v' || j.version);
    perform private.feed('📮 Parcel ' || j.public_reference || ': no rider took it, closed', '/courier/', true);
  end loop;

  for j in select d.id, d.version, e.point, c.offer_radius_m, d.service_area_id from public.delivery_jobs d
            join public.delivery_service_configs c on c.service_area_id = d.service_area_id and c.auto_offer
            join private.delivery_job_endpoints e on e.delivery_job_id = d.id and e.contact_kind = 'pickup'
            where d.status = 'requested' order by d.requested_at for update of d skip locked loop
    -- A rider who said no is not asked again; one who missed it waits a minute.
    select n.driver_id into v_driver from public.nearest_drivers(j.point, j.offer_radius_m, 20) n
     where exists (select from public.delivery_driver_pilot_access p where p.driver_id = n.driver_id
                    and p.service_area_id = j.service_area_id and p.status = 'active' and (p.expires_at is null or p.expires_at > now()))
       and not exists (select from private.delivery_job_assignments a where a.delivery_job_id = j.id and a.driver_id = n.driver_id
                    and (a.status = 'rejected' or a.responded_at > now() - interval '1 minute'))
     order by n.distance_m limit 1;
    if v_driver is not null then
      begin
        perform private.courier_offer(j.id, v_driver, null, 'auto:v' || j.version);
      exception when check_violation then null;   -- taken by a food order meanwhile; next tick
      end;
    end if;
  end loop;
end $$;

-- Names, phones, addresses and exact points go 90 days after a parcel closes.
-- The money and the steps stay. Quotes hold points too and are only a short offer.
alter table private.delivery_job_endpoints alter column point drop not null;
create function private.courier_redact_point() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.redacted_at is not null then new.point := null; end if;
  return new;
end $$;
create trigger courier_redact_point before update on private.delivery_job_endpoints
  for each row execute function private.courier_redact_point();

-- p_user: that sender's closed parcels now, because they deleted their account.
create function private.courier_redact(p_user uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from private.delivery_quotes where created_at < now() - interval '2 days' or created_by_user_id = p_user;
  update private.delivery_job_endpoints e
     set address_ciphertext = null, contact_name_ciphertext = null, phone_e164_ciphertext = null,
         phone_last4 = null, notes_ciphertext = null, redacted_at = now()
    from public.delivery_jobs j
   where j.id = e.delivery_job_id and e.redacted_at is null
     and case when p_user is null then j.updated_at < now() - interval '90 days' else j.requester_user_id = p_user end
     and j.status in ('delivered','returned','cancelled','completed','lost','damaged','disposed','handed_to_ops');
  update private.delivery_job_parcel_details p set description_ciphertext = null, redacted_at = now()
    from private.delivery_job_endpoints e
   where e.delivery_job_id = p.delivery_job_id and e.redacted_at is not null and p.redacted_at is null;
end $$;

select cron.schedule('sharmeats-courier-sweep', '20 seconds', 'select private.courier_sweep();');
select cron.schedule('sharmeats-courier-redact', '40 3 * * *', 'select private.courier_redact();');

-- ================= EXISTING FUNCTIONS THAT LEARN ABOUT PARCELS =================
-- Patched in place, so a body changed since this was written is kept and an
-- unexpected one stops the migration.
create function pg_temp.patch(p_fn regprocedure, p_old text, p_new text) returns void language plpgsql as $$
declare src text := pg_get_functiondef(p_fn);
begin
  if (length(src) - length(replace(src, p_old, ''))) <> length(p_old) then
    raise exception 'PATCH_ANCHOR_NOT_UNIQUE in %', p_fn;
  end if;
  execute replace(src, p_old, p_new);
end $$;

select pg_temp.patch('private.driver_period(date,date)', 'from private.settlement_orders s cross join bounds',
  'from (select driver_id, delivered_at, earnings, driver_ready from private.settlement_orders
      union all select driver_id, finished_at, earning_egp, true from private.courier_earnings) s cross join bounds');
select pg_temp.patch('public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer)',
  '    union all
    select r.id,r.recorded_at,',
  '    union all
    select e.job_id,e.finished_at,''earnings'',e.earning_egp,false,null,e.driver_id,
      private.driver_company_at(e.driver_id,e.finished_at),''Parcel ''||e.reference
    from private.courier_earnings e where e.finished_at>=p_start and e.finished_at<p_end
    union all
    select r.id,r.recorded_at,');
select pg_temp.patch('public.delivery_cash_report(timestamptz,timestamptz,uuid,uuid,text,integer)',
  'case when e.kind=''cod_collected'' then', 'case when e.kind=''cod_collected'' and e.order_id is not null then');
select pg_temp.patch('public.anonymize_my_account()', '  perform private.anonymize_customer_account_impl();',
  '  if exists (select 1 from public.delivery_jobs j where j.requester_user_id = v_uid
      and j.status not in (''delivered'',''returned'',''cancelled'',''completed'',''lost'',''damaged'',''disposed'',''handed_to_ops'')) then
    raise exception ''ACTIVE_ORDER'' using errcode = ''check_violation'';
  end if;
  perform private.courier_redact(v_uid);

  perform private.anonymize_customer_account_impl();');
select pg_temp.patch('private.feed_event()', ', ''update''), ''_'', '' ''), ''/delivery-operations/'');',
  ', ''update''), ''_'', '' ''), ''/courier/'');');
select pg_temp.patch('public.is_repeatable_order_push(text)', '''new_message'',',
  '''new_message'',''courier_offer'',''courier_accepted'',''courier_picked_up'',''courier_delivered'',
    ''courier_problem'',''courier_cancelled'',''courier_cancelled_driver'',');
select pg_temp.patch('public.claim_enqueued_order_push(uuid,text,uuid)', 'order_id=p_order_id', 'order_id is not distinct from p_order_id');
select pg_temp.patch('private.push_surface_matches(text,uuid,text,uuid,text)',
  '  if ev in (''support_new_message'',''kyc_submitted'') then',
  '  if ev like ''courier\_%'' then
    return ref is null and route ~ ''^/courier/[0-9a-f-]{36}$'' and exists(select from public.delivery_jobs j
      where j.id::text=split_part(route,''/'',3) and case when ev in (''courier_offer'',''courier_cancelled_driver'')
        then surface=''driver'' and exists(select from public.drivers d where d.profile_id=uid and d.is_active)
        else surface=''customer'' and j.requester_user_id=uid end);
  end if;
  if ev in (''support_new_message'',''kyc_submitted'') then');

-- ================= GRANTS (house rule 3) =================
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, n.nspname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname = 'private' and (p.proname like 'courier\_%' or p.proname = 'require_courier_operator'))
               or (n.nspname = 'public' and p.proname in ('courier_options','quote_my_courier','book_my_courier','my_courier_jobs',
                     'my_courier_work','respond_courier_offer','courier_rider_step','admin_courier_board','admin_offer_courier',
                     'admin_courier_step','admin_set_courier_prices')) loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.nspname = 'public' then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;
-- The home screen asks this before anyone signs in; it says yes or no only.
grant execute on function public.courier_options() to anon;
