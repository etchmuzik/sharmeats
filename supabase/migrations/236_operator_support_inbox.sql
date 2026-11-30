-- One operator owns a live case. Row locks serialize competing actions and
-- retries do not append another audit event.
create or replace function public.claim_support_case(p_case_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare actor uuid := auth.uid(); c public.support_cases;
begin
 if actor is null or coalesce(public.auth_role()::text,'') not in ('admin','dispatcher') then
   raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
 select * into c from public.support_cases where id=p_case_id for update;
 if not found or c.status in ('resolved','closed') then raise exception 'CASE_UNAVAILABLE' using errcode='23514'; end if;
 if c.assigned_to=actor then return; end if;
 if c.assigned_to is not null then raise exception 'CASE_OWNED' using errcode='23514'; end if;
 update public.support_cases set assigned_to=actor, status=case when status='open' then 'waiting_ops' else status end where id=c.id;
 insert into public.support_case_events(case_id,event,actor_id) values(c.id,'assigned',actor);
end $$;
revoke all on function public.claim_support_case(uuid) from public, anon;
grant execute on function public.claim_support_case(uuid) to authenticated;

create or replace function public.release_support_case(p_case_id uuid,p_expected_owner uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare actor uuid:=auth.uid(); actor_role text:=public.auth_role()::text; c public.support_cases;
begin
 if actor is null or coalesce(actor_role,'') not in ('admin','dispatcher') then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
 select * into c from public.support_cases where id=p_case_id for update;
 if not found or c.status in ('resolved','closed') then raise exception 'CASE_UNAVAILABLE' using errcode='23514'; end if;
 if c.assigned_to is null then return; end if;
 if c.assigned_to is distinct from p_expected_owner or (actor_role <> 'admin' and c.assigned_to<>actor) then
   raise exception 'CASE_OWNED' using errcode='23514'; end if;
 update public.support_cases set assigned_to=null where id=c.id;
 insert into public.support_case_events(case_id,event,actor_id,metadata) values(c.id,'unassigned',actor,jsonb_build_object('previous_owner',c.assigned_to));
end $$;
revoke all on function public.release_support_case(uuid,uuid) from public,anon;
grant execute on function public.release_support_case(uuid,uuid) to authenticated;

create or replace function public.resolve_support_case(p_case_id uuid,p_resolution_code text,p_note text default null) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare actor uuid:=auth.uid(); c public.support_cases; note text:=nullif(trim(p_note),'');
begin
 if actor is null or coalesce(public.auth_role()::text,'') not in ('admin','dispatcher') then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
 if p_resolution_code is null or p_resolution_code not in ('refunded','credited','redelivered','explained','no_action','duplicate','unreachable')
   or length(note)>2000 then raise exception 'INVALID_RESOLUTION' using errcode='23514'; end if;
 select * into c from public.support_cases where id=p_case_id for update;
 if not found then raise exception 'CASE_UNAVAILABLE' using errcode='23514'; end if;
 if c.assigned_to is distinct from actor then raise exception 'CASE_OWNED' using errcode='23514'; end if;
 if c.status in ('resolved','closed') then
   if c.resolution_code=p_resolution_code and c.resolution_note is not distinct from note then return; end if;
   raise exception 'CASE_UNAVAILABLE' using errcode='23514';
 end if;
 if c.reason_code='food_safety' and note is null then raise exception 'INCIDENT_NOTE_REQUIRED' using errcode='23514'; end if;
 update public.support_cases set status='resolved',resolved_at=now(),resolution_code=p_resolution_code,resolution_note=note where id=c.id;
 insert into public.support_case_events(case_id,event,actor_id,metadata) values(c.id,'resolved',actor,jsonb_build_object('resolution_code',p_resolution_code));
end $$;
revoke all on function public.resolve_support_case(uuid,text,text) from public, anon;
grant execute on function public.resolve_support_case(uuid,text,text) to authenticated;

-- Scope both general and case replies explicitly. The customer id is checked
-- against the case before a message, first-response timestamp, or push exists.
create or replace function public.reply_to_support_inbox(p_customer_id uuid,p_case_id uuid,p_message text,p_request_id uuid)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare actor uuid:=auth.uid(); c public.support_cases; msg public.support_messages; body_text text:=trim(p_message); code text;
begin
 if actor is null or public.auth_role()::text is distinct from 'admin' then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
 perform public.require_admin();
 if p_customer_id is null or p_request_id is null or body_text is null or length(body_text) not between 1 and 1800 then
   raise exception 'INVALID_MESSAGE' using errcode='23514'; end if;
 perform pg_advisory_xact_lock(hashtextextended('support:'||p_customer_id::text,0));
 if p_case_id is not null then
   select * into c from public.support_cases where id=p_case_id and customer_id=p_customer_id for update;
   if not found then raise exception 'CASE_UNAVAILABLE' using errcode='23514'; end if;
   select short_code into code from public.orders where id=c.order_id;
   if code is not null then body_text:='#'||code||chr(10)||body_text; end if;
 end if;
 select * into msg from public.support_messages where user_id=p_customer_id and client_request_id=p_request_id;
 if found then
   if not msg.from_support or msg.author_id is distinct from actor or msg.case_id is distinct from p_case_id or msg.body<>body_text then
     raise exception 'REQUEST_CHANGED' using errcode='23514'; end if;
   return msg.id;
 end if;
 if p_case_id is not null then
   if c.status in ('resolved','closed') then raise exception 'CASE_UNAVAILABLE' using errcode='23514'; end if;
   if c.assigned_to is distinct from actor then raise exception 'CASE_OWNED' using errcode='23514'; end if;
 elsif not exists(select 1 from public.support_messages m where m.user_id=p_customer_id and m.case_id is null) then
   raise exception 'THREAD_UNAVAILABLE' using errcode='23514';
 end if;
 insert into public.support_messages(user_id,author_id,from_support,case_id,body,client_request_id)
   values(p_customer_id,actor,true,p_case_id,body_text,p_request_id) returning * into msg;
 if p_case_id is not null then
   update public.support_cases set first_responded_at=coalesce(first_responded_at,msg.created_at),last_message_at=msg.created_at,
     status='waiting_customer' where id=c.id;
   if c.first_responded_at is null then
     insert into public.support_case_events(case_id,event,actor_id) values(c.id,'first_response',actor);
   end if;
 end if;
 return msg.id;
end $$;
revoke all on function public.reply_to_support_inbox(uuid,uuid,text,uuid) from public,anon;
grant execute on function public.reply_to_support_inbox(uuid,uuid,text,uuid) to authenticated;

create or replace function public.mark_support_inbox_read(p_customer_id uuid,p_case_id uuid,p_message_ids uuid[])
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or public.auth_role()::text is distinct from 'admin' then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
 perform public.require_admin();
 if coalesce(cardinality(p_message_ids),0)>100 then raise exception 'INVALID_MESSAGES' using errcode='23514'; end if;
 update public.support_messages set read_at=now() where user_id=p_customer_id and case_id is not distinct from p_case_id
   and id=any(p_message_ids) and not from_support and read_at is null;
end $$;
revoke all on function public.mark_support_inbox_read(uuid,uuid,uuid[]) from public,anon;
grant execute on function public.mark_support_inbox_read(uuid,uuid,uuid[]) to authenticated;

create index if not exists support_general_messages_idx on public.support_messages(user_id, created_at desc, id desc) where case_id is null;
create index if not exists support_case_unread_idx on public.support_messages(case_id) where not from_support and read_at is null;

create or replace function public.support_operator_queue(p_view text,p_offset integer default 0)
returns table(case_id uuid,customer_id uuid,customer_name text,order_code text,reason_code text,priority text,status text,
  owner_id uuid,owner_name text,response_due_at timestamptz,resolution_due_at timestamptz,first_responded_at timestamptz,
  resolution_code text,resolution_note text,unread bigint,last_body text,last_at timestamptz)
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null or public.auth_role()::text is distinct from 'admin' then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
 perform public.require_admin();
 if p_view is null or p_view not in ('active','closed','general') or p_offset is null or p_offset<0 then
   raise exception 'INVALID_FILTER' using errcode='23514'; end if;
 if p_view='general' then
   return query
   with latest as (
    select distinct on(m.user_id) m.user_id,m.body,m.created_at,m.id from public.support_messages m
      where m.case_id is null order by m.user_id,m.created_at desc,m.id desc
   ), page as (
    select * from latest order by created_at desc,id desc limit 26 offset p_offset
   )
   select null::uuid,p.user_id,u.display_name,null::text,null::text,null::text,null::text,null::uuid,null::text,
     null::timestamptz,null::timestamptz,null::timestamptz,null::text,null::text,
     (select count(*) from public.support_messages m where m.user_id=p.user_id and m.case_id is null and not m.from_support and m.read_at is null),
     p.body,p.created_at from page p join public.users u on u.id=p.user_id order by p.created_at desc,p.id desc;
 else
   return query
   with matching as (
    select c.*,case c.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end as rank,
      case when c.first_responded_at is null then c.first_response_due_at else c.resolution_due_at end as deadline,
      case when p_view='closed' then coalesce(greatest(c.closed_at,c.resolved_at),c.last_message_at) else c.last_message_at end as recent
    from public.support_cases c where (c.status in ('resolved','closed'))=(p_view='closed')
   ), page as (
    select * from matching m order by case when p_view='active' then m.rank end,
      case when p_view='active' then m.deadline end, m.recent desc,m.id limit 26 offset p_offset
   )
   select p.id,p.customer_id,u.display_name,o.short_code,p.reason_code,p.priority,p.status,p.assigned_to,staff.display_name,
     p.first_response_due_at,p.resolution_due_at,p.first_responded_at,p.resolution_code,p.resolution_note,
     (select count(*) from public.support_messages m where m.case_id=p.id and not m.from_support and m.read_at is null),
     (select m.body from public.support_messages m where m.case_id=p.id order by m.created_at desc,m.id desc limit 1),p.last_message_at
   from page p join public.users u on u.id=p.customer_id left join public.users staff on staff.id=p.assigned_to
     left join public.orders o on o.id=p.order_id
   order by case when p_view='active' then p.rank end,case when p_view='active' then p.deadline end,p.recent desc,p.id;
 end if;
end $$;
revoke all on function public.support_operator_queue(text,integer) from public,anon;
grant execute on function public.support_operator_queue(text,integer) to authenticated;
