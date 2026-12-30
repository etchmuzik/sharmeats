-- Keep the order chat in step between the customer, the restaurant and the rider.
--
-- 1. One read_at was shared by everyone on the order, so a rider opening the chat
--    cleared the restaurant's unread count for a message the kitchen never saw.
--    Each side now has its own read record. read_at stays as "somebody read it".
-- 2. A send whose answer was lost could only be repeated as a second message. A
--    send can now carry its own id, and repeating that id returns the first one.
-- 3. The restaurant dashboard had no way to list its chats. merchant_order_threads()
--    gives counts and times, never what was written.
--
-- Installed apps keep calling the same functions with the same arguments.

alter table public.order_messages add column client_id uuid;
create unique index order_messages_client_id_key on public.order_messages (sender_id, client_id);
comment on column public.order_messages.client_id is
  'Chosen by the sending app and kept for retries, so one message is stored once.';

create table private.order_message_reads (
  message_id uuid not null references public.order_messages(id) on delete cascade,
  side text not null,          -- customer, restaurant, or the rider's drivers.id
  read_at timestamptz not null default now(),
  primary key (message_id, side)
);
alter table private.order_message_reads enable row level security;
revoke all on private.order_message_reads from public, anon, authenticated;

insert into private.order_message_reads (message_id, side, read_at)
select m.id, s.side, m.read_at from public.order_messages m
cross join (values ('customer'), ('restaurant')) s(side) where m.read_at is not null;

-- Messages the caller's side has not read. The whole kitchen is one side; a rider
-- who takes over an order starts with their own. A person can hold two sides.
create function private.unread_order_messages(p_order_id uuid default null)
returns table (message_id uuid, order_id uuid, side text)
language sql stable security definer set search_path = '' as $$
  select m.id, o.id, p.side
  from public.order_messages m
  join public.orders o on o.id = m.order_id
  cross join lateral (
    select 'customer'::text as side where o.user_id = (select auth.uid())
    union all
    select d.id::text from public.drivers d
     where d.id = o.assigned_driver_id and d.profile_id = (select auth.uid())
    union all
    select 'restaurant' from public.merchant_staff s
     where s.restaurant_id = o.restaurant_id and s.profile_id = (select auth.uid())
  ) p
  where (p_order_id is null or m.order_id = p_order_id)
    and m.sender_id <> (select auth.uid())
    and not (p.side = 'restaurant' and m.sender_role = 'merchant_staff')
    and not exists (select from private.order_message_reads r where r.message_id = m.id and r.side = p.side);
$$;
revoke all on function private.unread_order_messages(uuid) from public, anon, authenticated;

create or replace function public.mark_order_thread_read(p_order_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'AUTH_REQUIRED' using errcode = 'check_violation'; end if;
  if not public.can_access_order_thread(p_order_id) then raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation'; end if;
  insert into private.order_message_reads (message_id, side)
  select u.message_id, u.side from private.unread_order_messages(p_order_id) u
  on conflict do nothing;
  update public.order_messages
     set read_at = now()
   where order_id = p_order_id and sender_id <> v_user and read_at is null;
end;
$$;

-- A finished order leaves the kitchen's queue, so its messages stop counting for
-- the kitchen a day later. Otherwise the badge could never be cleared.
create or replace function public.my_unread_message_count()
returns int language sql stable security definer set search_path = public, pg_temp as $$
  select count(distinct u.message_id)::int
  from private.unread_order_messages() u
  join public.order_messages m on m.id = u.message_id
  join public.orders o on o.id = u.order_id
  where u.side <> 'restaurant'
     or o.status not in ('delivered', 'cancelled', 'rejected')
     or m.created_at > now() - interval '24 hours';
$$;

drop function public.send_order_message(uuid, text);
create function public.send_order_message(p_order_id uuid, p_body text, p_client_id uuid default null)
returns public.order_messages
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  v_order public.orders;
  v_role app_role;
  v_msg public.order_messages;
begin
  if v_user is null then raise exception 'AUTH_REQUIRED' using errcode = 'check_violation'; end if;
  if p_body is null or length(btrim(p_body)) = 0 then raise exception 'EMPTY_MESSAGE' using errcode = 'check_violation'; end if;
  if not public.can_access_order_thread(p_order_id) then raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation'; end if;

  select * into v_order from public.orders where id = p_order_id;

  if v_order.user_id = v_user then
    v_role := 'customer';
  elsif exists (select 1 from public.drivers d where d.id = v_order.assigned_driver_id and d.profile_id = v_user) then
    v_role := 'driver';
  elsif public.is_merchant_staff(v_order.restaurant_id) then
    v_role := 'merchant_staff';
  else
    v_role := 'admin';
  end if;

  insert into public.order_messages (order_id, sender_id, sender_role, body, client_id)
  values (p_order_id, v_user, v_role, btrim(p_body), p_client_id)
  on conflict (sender_id, client_id) do nothing
  returning * into v_msg;

  if v_msg.id is null then
    select * into v_msg from public.order_messages where sender_id = v_user and client_id = p_client_id;
    if v_msg.order_id is distinct from p_order_id or v_msg.body is distinct from btrim(p_body) then
      raise exception 'MESSAGE_ID_REUSED' using errcode = 'check_violation';
    end if;
  end if;
  return v_msg;
end;
$$;
revoke all on function public.send_order_message(uuid, text, uuid) from public, anon;
grant execute on function public.send_order_message(uuid, text, uuid) to authenticated;
comment on function public.send_order_message(uuid, text, uuid) is
  'Sends a message on an order thread as the caller''s real role on that order. Repeating p_client_id returns the stored message instead of adding another.';

create function public.merchant_order_threads()
returns table (order_id uuid, restaurant_id uuid, short_code text, order_status text, unread int, last_message_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with unread as (
    select u.order_id, count(*)::int as n from private.unread_order_messages() u
    where u.side = 'restaurant' group by u.order_id
  )
  select o.id, o.restaurant_id, o.short_code, o.status::text, coalesce(max(u.n), 0), max(m.created_at)
  from public.merchant_staff s
  join public.orders o on o.restaurant_id = s.restaurant_id
  join public.order_messages m on m.order_id = o.id
  left join unread u on u.order_id = o.id
  where s.profile_id = (select auth.uid())
  group by o.id
  having o.status not in ('delivered', 'cancelled', 'rejected') or max(m.created_at) > now() - interval '24 hours'
  order by max(m.created_at) desc;
$$;
revoke all on function public.merchant_order_threads() from public, anon;
grant execute on function public.merchant_order_threads() to authenticated;
comment on function public.merchant_order_threads() is
  'The caller''s restaurant chats: live orders, and finished ones for a day after the last message. Counts and times only.';
