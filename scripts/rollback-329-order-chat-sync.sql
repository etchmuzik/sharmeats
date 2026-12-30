-- Takes away what 329_order_chat_sync.sql added. Run it as one transaction, and
-- put the earlier restaurant dashboard back first: the new one needs these functions.
-- Messages stay. Who read what goes back to one shared mark.
drop function public.merchant_order_threads();
drop function public.send_order_message(uuid, text, uuid);
create or replace function public.send_order_message(p_order_id uuid, p_body text)
returns public.order_messages
language plpgsql
security definer set search_path = public, pg_temp
as $$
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

  insert into public.order_messages (order_id, sender_id, sender_role, body)
  values (p_order_id, v_user, v_role, btrim(p_body))
  returning * into v_msg;

  return v_msg;
end;
$$;
revoke all on function public.send_order_message(uuid, text) from public, anon;
grant execute on function public.send_order_message(uuid, text) to authenticated;
create or replace function public.mark_order_thread_read(p_order_id uuid)
returns void
language plpgsql
security definer set search_path = public, pg_temp
as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'AUTH_REQUIRED' using errcode = 'check_violation'; end if;
  if not public.can_access_order_thread(p_order_id) then raise exception 'NOT_AUTHORIZED' using errcode = 'check_violation'; end if;
  update public.order_messages
     set read_at = now()
   where order_id = p_order_id and sender_id <> v_user and read_at is null;
end;
$$;
create or replace function public.my_unread_message_count()
returns int
language sql
stable
security definer set search_path = public, pg_temp
as $$
  select count(*)::int
  from public.order_messages m
  where m.read_at is null
    and m.sender_id <> auth.uid()
    and public.can_access_order_thread(m.order_id);
$$;
drop function private.unread_order_messages(uuid);
drop table private.order_message_reads;
drop index public.order_messages_client_id_key;
alter table public.order_messages drop column client_id;
