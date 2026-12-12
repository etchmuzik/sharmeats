-- Draft rollout: persist one AI job per new customer message, even on older apps.
insert into public.platform_settings(key,value) values ('support_ai_enabled','false'::jsonb)
on conflict (key) do nothing;

create table private.support_ai_jobs (
  message_id uuid primary key references public.support_messages(id) on delete cascade,
  created_at timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  finished_at timestamptz
);
create index support_ai_pending on private.support_ai_jobs(created_at,message_id) where finished_at is null;
alter table private.support_ai_jobs enable row level security;
revoke all on private.support_ai_jobs from public, anon, authenticated;

create function private.support_ai_enabled() returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select exists(select from public.platform_settings where key='support_ai_enabled' and value='true'::jsonb)
$$;
revoke all on function private.support_ai_enabled() from public, anon, authenticated;

create function private.queue_support_ai() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not new.from_support and private.support_ai_enabled() then
    insert into private.support_ai_jobs(message_id) values(new.id) on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function private.queue_support_ai() from public, anon, authenticated;
create trigger support_ai_enqueue after insert on public.support_messages
for each row execute function private.queue_support_ai();

create function public.support_ai_claim(p_limit integer default 10)
returns table(message_id uuid, lease_token uuid, body text, reason text, order_status text)
language sql security definer set search_path=public,pg_temp as $$
  with picked as (
    select j.message_id from private.support_ai_jobs j
      where private.support_ai_enabled() and j.finished_at is null
        and (j.lease_until is null or j.lease_until <= now())
      order by j.created_at,j.message_id limit greatest(0,least(coalesce(p_limit,10),20))
      for update skip locked
  ), leased as (
    update private.support_ai_jobs j set lease_until=now()+interval '90 seconds',lease_token=gen_random_uuid()
      from picked p where p.message_id=j.message_id returning j.message_id,j.lease_token
  )
  select l.message_id,l.lease_token,m.body,c.reason_code,o.status::text
    from leased l join public.support_messages m on m.id=l.message_id and not m.from_support
    left join public.support_cases c on c.id=m.case_id and c.customer_id=m.user_id
    left join public.orders o on o.id=c.order_id and o.user_id=m.user_id
$$;
revoke all on function public.support_ai_claim(integer) from public, anon, authenticated;
grant execute on function public.support_ai_claim(integer) to service_role;

create function public.support_ai_finish(p_message uuid,p_lease uuid,p_body text,p_action text)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare
  m public.support_messages;
  c public.support_cases;
  j private.support_ai_jobs;
begin
  if not private.support_ai_enabled() then return false; end if;
  if coalesce(p_action,'') not in ('reply','ops','urgent') or p_body is null
      or length(trim(p_body)) not between 1 and 2000 then
    raise exception 'INVALID_AI_REPLY';
  end if;
  select * into j from private.support_ai_jobs
    where message_id=p_message and lease_token=p_lease and lease_until>now() and finished_at is null
    for update;
  if not found then return false; end if;
  select * into m from public.support_messages where id=p_message and not from_support;
  if not found then return false; end if;
  if m.case_id is not null then
    select * into c from public.support_cases where id=m.case_id and customer_id=m.user_id for update;
    if not found or c.status in ('resolved','closed') then
      update private.support_ai_jobs set finished_at=now(),lease_token=null where message_id=p_message;
      return false;
    end if;
  end if;
  insert into public.support_messages(user_id,from_support,case_id,body)
    values(m.user_id,true,m.case_id,trim(p_body));
  if m.case_id is not null then
    update public.support_cases set
      first_responded_at=coalesce(first_responded_at,now()),last_message_at=now(),
      status=case when p_action in ('ops','urgent') then 'waiting_ops' else status end,
      priority=case when p_action='urgent' then 'urgent' else priority end
    where id=m.case_id and customer_id=m.user_id;
  end if;
  update private.support_ai_jobs set finished_at=now(),lease_token=null where message_id=p_message;
  return true;
end $$;
revoke all on function public.support_ai_finish(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.support_ai_finish(uuid,uuid,text,text) to service_role;

create function private.tick_support_ai() returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare endpoint text; secret text;
begin
  if not private.support_ai_enabled() then return; end if;
  delete from private.support_ai_jobs where finished_at<now()-interval '30 days';
  if not exists(select from private.support_ai_jobs where finished_at is null
      and (lease_until is null or lease_until<=now())) then return; end if;
  select value#>>'{}' into endpoint from public.platform_settings where key='functions_base_url';
  if nullif(endpoint,'') is null then return; end if;
  select decrypted_secret into secret from vault.decrypted_secrets where name='push_internal_secret' limit 1;
  if nullif(secret,'') is null then return; end if;
  perform net.http_post(url:=rtrim(endpoint,'/')||'/support-ai',body:='{}'::jsonb,
    headers:=jsonb_build_object('Content-Type','application/json','x-internal-secret',secret));
end $$;
revoke all on function private.tick_support_ai() from public, anon, authenticated;

do $$ begin
  if exists(select from pg_namespace where nspname='cron') then
    perform cron.schedule('sharmeats-support-ai','15 seconds','select private.tick_support_ai();');
  end if;
end $$;
