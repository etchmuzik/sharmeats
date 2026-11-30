-- Order issues have their own conversations. Older general history was
-- backfilled into orderless cases by migration 151 and remains in general chat.
create function public.my_support_conversation(p_case_id uuid default null)
returns setof public.support_messages language sql stable security invoker
set search_path=public,pg_temp as $$
  select m.* from public.support_messages m
  left join public.support_cases c on c.id=m.case_id and c.customer_id=m.user_id
  where m.user_id=auth.uid()
    and case when p_case_id is null then m.case_id is null or (c.id is not null and c.order_id is null)
             else c.id=p_case_id and c.order_id is not null end
$$;
revoke all on function public.my_support_conversation(uuid) from public,anon;
grant execute on function public.my_support_conversation(uuid) to authenticated;

create function public.my_order_support_cases(p_order_id uuid default null,p_case_id uuid default null,p_offset integer default 0)
returns table(id uuid,order_id uuid,order_code text,reason_code text,status text,last_message_at timestamptz,unread bigint)
language sql stable security invoker set search_path=public,pg_temp as $$
  select c.id,c.order_id,o.short_code,c.reason_code,c.status,c.last_message_at,
    (select count(*) from public.support_messages m where m.case_id=c.id and m.user_id=auth.uid()
      and m.from_support and m.read_at is null)
  from public.support_cases c join public.orders o on o.id=c.order_id and o.user_id=auth.uid()
  where c.customer_id=auth.uid() and (p_order_id is null or c.order_id=p_order_id)
    and (p_case_id is null or c.id=p_case_id)
  order by c.last_message_at desc,c.id desc limit 26 offset greatest(0,p_offset)
$$;
revoke all on function public.my_order_support_cases(uuid,uuid,integer) from public,anon;
grant execute on function public.my_order_support_cases(uuid,uuid,integer) to authenticated;

create function public.mark_my_support_messages_read(p_case_id uuid,p_message_ids uuid[])
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED' using errcode='23514'; end if;
  if cardinality(p_message_ids)>100 then raise exception 'INVALID_MESSAGES' using errcode='23514'; end if;
  update public.support_messages m set read_at=now()
    where m.user_id=auth.uid() and m.from_support and m.read_at is null and m.id=any(p_message_ids)
      and ((p_case_id is null and m.case_id is null) or exists (
        select from public.support_cases c where c.id=m.case_id and c.customer_id=auth.uid()
          and case when p_case_id is null then c.order_id is null else c.order_id is not null and c.id=p_case_id end
      ));
end $$;
revoke all on function public.mark_my_support_messages_read(uuid,uuid[]) from public,anon;
grant execute on function public.mark_my_support_messages_read(uuid,uuid[]) to authenticated;

-- Let the shared push/outbox transport carry the conversation route even
-- when Expo has no device token. Skip transport on a disconnected local stack.
create or replace function public.notify_support_message()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  endpoint text; secret text; headers jsonb:='{"Content-Type":"application/json"}'::jsonb;
  recipients jsonb; payload jsonb; related_order uuid;
begin
  select value#>>'{}' into endpoint from public.platform_settings where key='functions_base_url';
  if nullif(endpoint,'') is null then return new; end if;
  begin
    select decrypted_secret into secret from vault.decrypted_secrets where name='push_internal_secret';
  exception when others then secret:=null;
  end;
  if nullif(secret,'') is not null then headers:=headers||jsonb_build_object('x-internal-secret',secret); end if;
  if new.from_support then
    select order_id into related_order from public.support_cases where id=new.case_id and customer_id=new.user_id;
    recipients:=jsonb_build_array(new.user_id);
    payload:=jsonb_strip_nulls(jsonb_build_object('event','support_reply','orderId',related_order,
      'route',case when related_order is null then '/support' else '/support/case/'||new.case_id::text end));
  else
    select jsonb_build_array(u.id) into recipients from public.support_cases c
      join public.users u on u.id=c.assigned_to and u.role='admin'
      where c.id=new.case_id and c.customer_id=new.user_id;
    if recipients is null then
      select coalesce(jsonb_agg(u.id),'[]') into recipients from public.users u where u.role='admin';
    end if;
    payload:=jsonb_build_object('event','support_new_message');
  end if;
  if recipients<>'[]'::jsonb then
    perform net.http_post(url:=endpoint||'/expo-push',headers:=headers,body:=payload||jsonb_build_object('recipientUserIds',recipients,'supportMessageId',new.id));
  end if;
  return new;
exception when others then return new;
end $$;
revoke all on function public.notify_support_message() from public,anon,authenticated;
