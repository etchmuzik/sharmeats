-- Tell the team, once, when a person is waiting on them.
--
-- Before this, a general support message, a restaurant claim, a finished set of
-- documents and a rider application reached admins only as an app push, or not
-- at all. The Telegram ops channel already works, so these events use it too.
-- Alerts say what kind of thing is waiting and where to open it. They never
-- carry a name, phone number, message text or document detail.
-- Nothing here can block the customer's, owner's or rider's own save.
set local lock_timeout = '3s';

insert into public.platform_settings(key, value) values
  ('support_opens_at', '"12:00"'::jsonb),
  ('support_closes_at', '"24:00"'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- One sender with an hourly ceiling per kind, so a flood of sign-ups or guest
-- chats cannot bury the channel. The 20th alert says the rest are held back.
-- ---------------------------------------------------------------------------
create table private.team_alert_log(
  id bigint generated always as identity primary key,
  kind text not null,
  sent_at timestamptz not null default clock_timestamp()
);
create index team_alert_log_recent on private.team_alert_log(kind, sent_at desc);
alter table private.team_alert_log enable row level security;
revoke all on private.team_alert_log from public, anon, authenticated;

create function private.team_alert(p_kind text, p_text text) returns void
language plpgsql security definer set search_path = '' as $$
declare recent integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('team-alert:' || p_kind, 0));
  select count(*) into recent from private.team_alert_log
    where kind = p_kind and sent_at > clock_timestamp() - interval '1 hour';
  if recent >= 20 then return; end if;
  insert into private.team_alert_log(kind) values (p_kind);
  perform public.ops_alert(p_text || case when recent = 19
    then ' More are arriving; further alerts of this kind are held for up to an hour.' else '' end);
exception when others then
  -- A failed alert must cost nobody their saved message, claim or upload.
  raise warning 'team alert failed: %', sqlstate;
end $$;
revoke all on function private.team_alert(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Support: one open "waiting" row per conversation, from the first customer
-- message until a person replies, the case closes or an admin says no reply is
-- needed. The unique key makes the alert exactly-once under concurrent sends.
-- ---------------------------------------------------------------------------
-- Replies written by software must never count as a person answering.
alter table public.support_messages add column automatic boolean not null default false;

create table private.support_waiting(
  user_id uuid not null references public.users(id) on delete cascade,
  case_id uuid references public.support_cases(id) on delete cascade,
  since timestamptz not null,
  reminded_at timestamptz
);
create unique index support_waiting_conversation on private.support_waiting
  (user_id, coalesce(case_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index support_waiting_case on private.support_waiting(case_id) where case_id is not null;
alter table private.support_waiting enable row level security;
revoke all on private.support_waiting from public, anon, authenticated;

create function private.track_support_waiting() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.from_support then
    if not new.automatic then
      delete from private.support_waiting w
        where w.user_id = new.user_id and w.case_id is not distinct from new.case_id;
    end if;
    return new;
  end if;
  insert into private.support_waiting(user_id, case_id, since)
    values (new.user_id, new.case_id, new.created_at) on conflict do nothing;
  -- An urgent case has already paged the owner when it was opened.
  if found and not exists (select from public.support_cases c
      where c.id = new.case_id and c.priority = 'urgent') then
    perform private.team_alert('support',
      'New customer message waiting for a reply. Open https://admin.sharmeats.online/support/');
  end if;
  return new;
exception when others then
  raise warning 'support waiting tracking failed: %', sqlstate;
  return new;
end $$;
revoke all on function private.track_support_waiting() from public, anon, authenticated;
create trigger support_messages_waiting after insert on public.support_messages
  for each row execute function private.track_support_waiting();

create function private.clear_closed_support_waiting() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.support_waiting where case_id = new.id;
  return new;
exception when others then return new;
end $$;
revoke all on function private.clear_closed_support_waiting() from public, anon, authenticated;
create trigger support_cases_clear_waiting after update of status on public.support_cases
  for each row when (new.status in ('resolved', 'closed'))
  execute function private.clear_closed_support_waiting();

-- Conversations already waiting appear in the inbox, but are marked as reminded:
-- turning this on must not send a burst about old messages.
insert into private.support_waiting(user_id, case_id, since, reminded_at)
select m.user_id, m.case_id, min(m.created_at), now()
  from public.support_messages m
  left join public.support_cases c on c.id = m.case_id
 where not m.from_support and (m.case_id is null or c.status not in ('resolved', 'closed'))
   and not exists (select from public.support_messages r
     where r.user_id = m.user_id and r.case_id is not distinct from m.case_id
       and r.from_support and r.created_at >= m.created_at)
 group by m.user_id, m.case_id;

-- ---------------------------------------------------------------------------
-- Support hours. Only minutes inside opening hours count towards the target,
-- so a message at 2 AM is due an hour after opening, not at 3 AM.
-- ---------------------------------------------------------------------------
create function private.support_is_open(p_at timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select from (select
      coalesce((select value #>> '{}' from public.platform_settings where key = 'support_opens_at'), '12:00')::time as o,
      coalesce((select value #>> '{}' from public.platform_settings where key = 'support_closes_at'), '24:00')::time as c) h
    where (p_at at time zone 'Africa/Cairo')::time >= h.o and (p_at at time zone 'Africa/Cairo')::time < h.c)
$$;
revoke all on function private.support_is_open(timestamptz) from public, anon, authenticated;

create function private.support_due_at(p_since timestamptz) returns timestamptz
language plpgsql stable security definer set search_path = '' as $$
declare
  opens time; closes time; remaining interval;
  first_day date := (p_since at time zone 'Africa/Cairo')::date;
  starts timestamptz; ends timestamptz;
begin
  select coalesce((select value #>> '{}' from public.platform_settings where key = 'support_opens_at'), '12:00')::time,
         coalesce((select value #>> '{}' from public.platform_settings where key = 'support_closes_at'), '24:00')::time,
         make_interval(mins => coalesce((select (value #>> '{}')::int from public.platform_settings
           where key = 'support_first_response_minutes'), 60))
    into opens, closes, remaining;
  if closes <= opens then return p_since + remaining; end if;
  for i in 0..14 loop
    starts := greatest((first_day + i + opens) at time zone 'Africa/Cairo', p_since);
    ends := (first_day + i + closes) at time zone 'Africa/Cairo';
    continue when ends <= starts;
    if ends - starts >= remaining then return starts + remaining; end if;
    remaining := remaining - (ends - starts);
  end loop;
  return p_since + remaining;
end $$;
revoke all on function private.support_due_at(timestamptz) from public, anon, authenticated;

-- One reminder per waiting conversation, sent together when several are due.
create function private.support_reminder_sweep() returns integer
language plpgsql security definer set search_path = '' as $$
declare due integer;
begin
  delete from private.team_alert_log where sent_at < now() - interval '7 days';
  if not private.support_is_open(now()) then return 0; end if;
  with marked as (
    update private.support_waiting w set reminded_at = now()
      where w.reminded_at is null and private.support_due_at(w.since) <= now()
      returning 1)
  select count(*) into due from marked;
  if due > 0 then
    perform public.ops_alert('Support reminder: '
      || case when due = 1 then '1 customer is' else due || ' customers are' end
      || ' still waiting for a first reply past the target time. Open https://admin.sharmeats.online/support/');
  end if;
  return due;
end $$;
revoke all on function private.support_reminder_sweep() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Restaurant claims, finished document sets and rider applications.
-- ---------------------------------------------------------------------------
create function private.alert_restaurant_claim() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.team_alert('claim',
    'New restaurant claim to check. Open https://admin.sharmeats.online/claims/');
  return new;
exception when others then
  raise warning 'claim alert failed: %', sqlstate;
  return new;
end $$;
revoke all on function private.alert_restaurant_claim() from public, anon, authenticated;
create trigger restaurant_claims_team_alert after insert on public.restaurant_claims
  for each row execute function private.alert_restaurant_claim();

create function private.alert_rider_application() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.team_alert('rider',
    'New rider application to review. Open https://admin.sharmeats.online/riders/');
  return new;
exception when others then
  raise warning 'rider application alert failed: %', sqlstate;
  return new;
end $$;
revoke all on function private.alert_rider_application() from public, anon, authenticated;
create trigger driver_applications_team_alert after insert on public.driver_applications
  for each row execute function private.alert_rider_application();

-- Alert when the set becomes ready to review: all three latest documents are
-- waiting or approved, and this upload is what made that true. Replacing one of
-- several waiting documents is silent. Fixing a rejected one alerts again.
create function private.alert_documents_ready() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  required text[] := case new.subject_type::text
    when 'restaurant' then array['commercial_reg', 'tax_card', 'food_license']
    when 'driver' then array['national_id', 'driving_license', 'vehicle_reg'] end;
  was_ready boolean; was_waiting boolean; is_ready boolean;
begin
  if required is null or new.status::text <> 'pending' or new.doc_type <> all(required) then return new; end if;
  -- Three uploads can finish together. Take turns so the last one sees the others.
  perform pg_advisory_xact_lock(hashtextextended('documents-ready:' || new.subject_id, 0));
  select count(*) filter (where d.status in ('pending', 'approved')) = 3,
         coalesce(bool_or(d.status = 'pending'), false)
    into was_ready, was_waiting
    from (select distinct on (k.doc_type) k.doc_type, k.status::text as status
            from public.kyc_documents k
           where k.subject_id = new.subject_id and k.subject_type = new.subject_type
             and k.doc_type = any(required) and k.id <> new.id
           order by k.doc_type, k.created_at desc, k.id desc) d;
  select count(*) filter (where d.status in ('pending', 'approved')) = 3 into is_ready
    from (select distinct on (k.doc_type) k.doc_type, k.status::text as status
            from public.kyc_documents k
           where k.subject_id = new.subject_id and k.subject_type = new.subject_type
             and k.doc_type = any(required)
           order by k.doc_type, k.created_at desc, k.id desc) d;
  if is_ready and not (was_ready and was_waiting) then
    perform private.team_alert('documents',
      case when new.subject_type::text = 'driver' then 'A rider''s' else 'A restaurant''s' end
      || ' documents are ready to review. Open https://admin.sharmeats.online/kyc/');
  end if;
  return new;
exception when others then
  raise warning 'documents alert failed: %', sqlstate;
  return new;
end $$;
revoke all on function private.alert_documents_ready() from public, anon, authenticated;
create trigger kyc_documents_team_alert after insert on public.kyc_documents
  for each row execute function private.alert_documents_ready();

-- ---------------------------------------------------------------------------
-- Exchange rates: speak when something goes stale and when it recovers, not
-- every morning in between. Same signature, checks and daily schedule.
-- ---------------------------------------------------------------------------
create table private.fx_alert_state(
  only_row boolean primary key default true check (only_row),
  currencies text[] not null default '{}',
  changed_at timestamptz not null default now()
);
alter table private.fx_alert_state enable row level security;
revoke all on private.fx_alert_state from public, anon, authenticated;
-- What is stale today has been reported every morning already.
insert into private.fx_alert_state(currencies)
select coalesce(array_agg(q.currency order by q.currency), '{}')
  from (values ('EUR'), ('USD'), ('GBP'), ('RUB')) as q(currency)
  left join public.fx_rates r on r.quote_currency = q.currency and r.status = 'active'
 where r.id is null or now() > r.stale_after;

create or replace function public.fx_rates_health_sweep()
returns integer
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_problems text;
  v_now text[];
  v_before text[];
begin
  select coalesce(array_agg(q.currency order by q.currency), '{}'),
         string_agg(q.currency || ': ' || case when r.id is null then 'NO ACTIVE RATE'
           else 'stale since ' || r.stale_after::date end, ', ')
    into v_now, v_problems
    from (values ('EUR'), ('USD'), ('GBP'), ('RUB')) as q(currency)
    left join public.fx_rates r
      on r.quote_currency = q.currency and r.status = 'active'
   where r.id is null or now() > r.stale_after;

  select currencies into v_before from private.fx_alert_state for update;
  v_before := coalesce(v_before, '{}');
  if not (v_now <@ v_before) then
    perform public.ops_alert(
      'FX RATE HEALTH: ' || cardinality(v_now) || ' currency(ies) need attention: ' || v_problems
      || '. Fix: admin_set_fx_rate(quote, rate, reason). The app labels these approximate/EGP-only meanwhile.');
  elsif cardinality(v_before) > 0 and cardinality(v_now) = 0 then
    perform public.ops_alert('FX RATE HEALTH: all exchange rates are up to date again.');
  end if;
  if v_now is distinct from v_before then
    insert into private.fx_alert_state(only_row, currencies) values (true, v_now)
      on conflict (only_row) do update set currencies = excluded.currencies, changed_at = now();
  end if;
  return cardinality(v_now);
end;
$function$;
revoke all on function public.fx_rates_health_sweep() from public, anon, authenticated;

do $$ begin
  if exists (select from pg_namespace where nspname = 'cron') then
    perform cron.schedule('sharmeats-support-reminder', '*/5 * * * *', 'select private.support_reminder_sweep();');
  end if;
end $$;
