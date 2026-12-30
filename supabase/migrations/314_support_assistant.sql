-- In-app support assistant, SWITCHED OFF. Rebuilt from the unmerged draft
-- h/sharmeats-ai-support-268 on top of the waiting list from migration 311.
--
-- It answers only from fixed, approved Arabic and English text. No outside AI
-- model is called. Each reply is stored with automatic = true, so the customer
-- keeps waiting for a person: no first-response time is set, the chat stays on
-- the waiting list and the reminder still fires.
--
-- Switch: platform_settings.support_assistant_enabled. Leave it false until
-- Etch says yes. Nothing is queued or sent while it is false.
set local lock_timeout = '3s';

insert into public.platform_settings(key, value) values ('support_assistant_enabled', 'false'::jsonb)
on conflict (key) do nothing;

create table private.support_assistant_jobs (
  message_id uuid primary key references public.support_messages(id) on delete cascade,
  created_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  finished_at timestamptz
);
create index support_assistant_pending on private.support_assistant_jobs(created_at, message_id) where finished_at is null;
alter table private.support_assistant_jobs enable row level security;
revoke all on private.support_assistant_jobs from public, anon, authenticated;

create function private.support_assistant_enabled() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from public.platform_settings where key = 'support_assistant_enabled' and value = 'true'::jsonb)
$$;
revoke all on function private.support_assistant_enabled() from public, anon, authenticated;

-- Wakes the worker when there is something to do. pg_net sends after commit.
create function private.tick_support_assistant() returns void
language plpgsql security definer set search_path = '' as $$
declare endpoint text; secret text;
begin
  if not private.support_assistant_enabled() then return; end if;
  delete from private.support_assistant_jobs where finished_at < now() - interval '30 days';
  if not exists(select from private.support_assistant_jobs where finished_at is null
      and (lease_until is null or lease_until <= now())) then return; end if;
  select value #>> '{}' into endpoint from public.platform_settings where key = 'functions_base_url';
  if nullif(endpoint, '') is null then return; end if;
  select decrypted_secret into secret from vault.decrypted_secrets where name = 'push_internal_secret' limit 1;
  if nullif(secret, '') is null then return; end if;
  perform net.http_post(url := rtrim(endpoint, '/') || '/support-assistant', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', secret));
end $$;
revoke all on function private.tick_support_assistant() from public, anon, authenticated;

create function private.queue_support_assistant() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not new.from_support and private.support_assistant_enabled() then
    insert into private.support_assistant_jobs(message_id) values (new.id) on conflict do nothing;
    perform private.tick_support_assistant();
  end if;
  return new;
exception when others then
  -- A customer's message is never lost to the assistant.
  raise warning 'support assistant queue failed: %', sqlstate;
  return new;
end $$;
revoke all on function private.queue_support_assistant() from public, anon, authenticated;
create trigger support_assistant_enqueue after insert on public.support_messages
  for each row execute function private.queue_support_assistant();

create function public.support_assistant_claim(p_limit integer default 10)
returns table(message_id uuid, lease_token uuid, body text, reason text, order_status text)
language sql security definer set search_path = '' as $$
  with picked as (
    select j.message_id from private.support_assistant_jobs j
     where private.support_assistant_enabled() and j.finished_at is null
       and (j.lease_until is null or j.lease_until <= now())
     order by j.created_at, j.message_id for update skip locked limit least(greatest(coalesce(p_limit, 10), 1), 25)
  ), leased as (
    update private.support_assistant_jobs j set lease_until = now() + interval '2 minutes', lease_token = gen_random_uuid()
      from picked p where p.message_id = j.message_id returning j.message_id, j.lease_token
  )
  select l.message_id, l.lease_token, m.body, c.reason_code::text, o.status::text
    from leased l join public.support_messages m on m.id = l.message_id and not m.from_support
    left join public.support_cases c on c.id = m.case_id and c.customer_id = m.user_id
    left join public.orders o on o.id = c.order_id and o.user_id = m.user_id
$$;
revoke all on function public.support_assistant_claim(integer) from public, anon, authenticated;
grant execute on function public.support_assistant_claim(integer) to service_role;

-- p_action: 'reply' and 'ops' store the text, 'urgent' also alerts the team at
-- once, 'skip' stores nothing and leaves the message to a person.
create function public.support_assistant_finish(p_message uuid, p_lease uuid, p_body text, p_action text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  m public.support_messages;
  c public.support_cases;
begin
  if not private.support_assistant_enabled() then return false; end if;
  if coalesce(p_action, '') not in ('reply', 'ops', 'urgent', 'skip')
     or (p_action <> 'skip' and coalesce(length(btrim(p_body)), 0) not between 1 and 2000) then
    raise exception 'INVALID_ASSISTANT_REPLY';
  end if;
  perform from private.support_assistant_jobs where message_id = p_message and lease_token = p_lease
    and lease_until > now() and finished_at is null for update;
  if not found then return false; end if;
  select * into m from public.support_messages where id = p_message and not from_support;
  if not found then return false; end if;
  -- Every path below ends this job.
  update private.support_assistant_jobs set finished_at = now(), lease_token = null where message_id = p_message;
  if m.case_id is not null then
    select * into c from public.support_cases where id = m.case_id and customer_id = m.user_id for update;
    if not found or c.status in ('resolved', 'closed') then return false; end if;
  end if;

  if p_action = 'urgent' then
    if m.case_id is not null and c.priority is distinct from 'urgent' then
      update public.support_cases set priority = 'urgent' where id = m.case_id;
    end if;
    perform private.team_alert('urgent',
      'URGENT customer message: possible food safety or health problem. Open https://admin.sharmeats.online/support/');
  end if;
  if p_action = 'skip' then return false; end if;

  -- A person has answered since, or the assistant has already said enough.
  if exists (select from public.support_messages r where r.user_id = m.user_id and r.case_id is not distinct from m.case_id
      and r.from_support and not r.automatic and r.created_at >= m.created_at) then return false; end if;
  if p_action <> 'urgent' and (select count(*) from public.support_messages r
      where r.user_id = m.user_id and r.case_id is not distinct from m.case_id and r.automatic
        and r.created_at > now() - interval '12 hours') >= 3 then return false; end if;

  insert into public.support_messages(user_id, from_support, automatic, case_id, body)
    values (m.user_id, true, true, m.case_id, btrim(p_body));
  if m.case_id is not null then
    update public.support_cases set last_message_at = now() where id = m.case_id;
  end if;
  return true;
end $$;
revoke all on function public.support_assistant_finish(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.support_assistant_finish(uuid, uuid, text, text) to service_role;

-- Retries only; the trigger above starts the normal run. Returns at once while off.
do $$ begin
  if exists(select from pg_namespace where nspname = 'cron') then
    perform cron.schedule('sharmeats-support-assistant', '* * * * *', 'select private.tick_support_assistant();');
  end if;
end $$;
