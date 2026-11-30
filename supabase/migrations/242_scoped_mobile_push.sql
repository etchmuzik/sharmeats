-- An Expo token is an installation of a specific EAS project. A profile may
-- legitimately use the customer, kitchen and driver apps on the same device.
alter table public.push_tokens add column app_surface text, add column expo_project_id uuid;
alter table public.push_tokens add constraint push_tokens_project_matches_surface check (
  (app_surface is null and expo_project_id is null) or
  (app_surface is not null and expo_project_id is not null and (app_surface,expo_project_id) in (
    ('customer','d3628b78-b35a-4d15-a48a-c12b9579b682'::uuid),
    ('driver','85b2822a-7672-4a68-b7af-364773c5500c'::uuid),
    ('restaurant','b0ee1d33-9c44-4d2a-9711-ec2d4f374eb0'::uuid)
  )));
-- Keep the existing register_push_token signature for installed binaries. The
-- scoped RPC reuses its validated, uniqueness-protected account transfer.
create function public.register_app_push_token(p_token text,p_platform text,p_app_surface text,p_project_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_app_surface is null or p_project_id is null or p_app_surface not in ('customer','driver','restaurant') then
    raise exception 'INVALID_PUSH_PROJECT' using errcode='23514';
  end if;
  if not exists(select from public.users u where u.id=auth.uid() and not u.is_blocked and
    (p_app_surface='customer' or (p_app_surface='driver' and (u.role='driver' or exists(
      select from public.drivers d where d.profile_id=u.id))) or (p_app_surface='restaurant' and
      (u.role='merchant_staff' or exists(select from public.merchant_staff m where m.profile_id=u.id))))) then
    raise exception 'INVALID_PUSH_ACCOUNT' using errcode='42501';
  end if;
  perform public.register_push_token(p_token,p_platform);
  update public.push_tokens set app_surface=p_app_surface,expo_project_id=p_project_id
    where user_id=auth.uid() and token=btrim(p_token)
      and (expo_project_id is null or (expo_project_id=p_project_id and app_surface=p_app_surface));
  if not found then raise exception 'INVALID_PUSH_PROJECT' using errcode='23514'; end if;
end $$;
revoke all on function public.register_app_push_token(text,text,text,uuid) from public,anon;
grant execute on function public.register_app_push_token(text,text,text,uuid) to authenticated;

-- Apply the same audience rule immediately before fresh and retried sends.
-- Subjects for KYC and restaurant settlement alerts were historically passed
-- in orderId. Driver settlements instead carry an explicit history route.
create function private.push_surface_matches(ev text,ref uuid,route text,uid uuid,surface text)
returns boolean language plpgsql stable set search_path='' as $$
begin
  if ev in ('support_new_message','kyc_submitted') then return false; end if; -- web operator inbox
  if ev in ('customer_handoff_request','order_item_decision','order_paid','order_accepted','order_ready',
      'order_picked_up','order_out_for_delivery','order_delivered','order_rejected','order_cancelled','driver_assigned','payment_failed') then
    return surface='customer' and exists(select from public.orders o where o.id=ref and o.user_id=uid);
  end if;
  if ev in ('merchant_handoff_request','merchant_ticket_update','order_placed_merchant','order_cancelled_merchant','low_rating') then
    return surface='restaurant' and exists(select from public.orders o join public.merchant_staff s on s.restaurant_id=o.restaurant_id
      where o.id=ref and s.profile_id=uid);
  end if;
  if ev in ('driver_pickup_update','driver_handoff_update','order_ready_pickup') then
    return surface='driver' and exists(select from public.orders o join public.drivers d on d.id=o.assigned_driver_id
      where o.id=ref and d.profile_id=uid and d.is_active);
  end if;
  if ev in ('new_offer','order_cancelled_driver') then
    return surface='driver' and exists(select from public.drivers d join public.order_assignments a on a.driver_id=d.id
      join public.orders o on o.id=a.order_id where d.profile_id=uid and d.is_active and a.order_id=ref and
      ((ev='new_offer' and a.status='offered' and a.offer_expires_at>statement_timestamp() and o.assigned_driver_id=d.id)
       or (ev='order_cancelled_driver' and o.status in ('cancelled','rejected'))));
  end if;
  if ev='new_message' then
    return exists(select from public.orders o where o.id=ref and
      ((surface='customer' and o.user_id=uid) or (surface='driver' and exists(select from public.drivers d where
        d.id=o.assigned_driver_id and d.profile_id=uid)) or (surface='restaurant' and exists(select from public.merchant_staff s
        where s.restaurant_id=o.restaurant_id and s.profile_id=uid))));
  end if;
  if ev in ('settlement_finalized','settlement_paid') then
    if route='/history' then return surface='driver' and exists(select from public.drivers d where d.profile_id=uid); end if;
    return surface='restaurant' and exists(select from public.restaurant_settlements rs join public.merchant_staff s
      on s.restaurant_id=rs.restaurant_id where rs.id=ref and s.profile_id=uid);
  end if;
  if ev in ('kyc_approved','kyc_rejected') then
    return exists(select from public.kyc_documents k where k.id=ref and
      ((surface='driver' and k.subject_type='driver' and exists(select from public.drivers d where d.id=k.subject_id and d.profile_id=uid))
      or (surface='restaurant' and k.subject_type='restaurant' and exists(select from public.merchant_staff s
        where s.restaurant_id=k.subject_id and s.profile_id=uid))));
  end if;
  if ev='tier_promoted' then
    -- The producer carries the audience in its route. Handle older entries
    -- only when a single customer/driver role is known.
    if route='/tier' then return surface='driver' and exists(select from public.drivers d where d.profile_id=uid); end if;
    if route='/rewards' then return surface='customer'; end if;
    return surface='customer' and not exists(select from public.drivers d where d.profile_id=uid);
  end if;
  if ev in ('support_reply','referral_rewarded','credit_issued','cart_reminder','reorder_reminder','campaign') then
    return surface='customer';
  end if;
  return false;
end $$;
revoke all on function private.push_surface_matches(text,uuid,text,uuid,text) from public,anon,authenticated;

create function public.scoped_push_targets(p_event text,p_reference_id uuid,p_route text,p_user_ids uuid[])
returns table(id uuid,token text,user_id uuid,expo_project_id uuid)
language sql stable security definer set search_path='' as $$
 select t.id,t.token,t.user_id,t.expo_project_id from public.push_tokens t
 join public.users u on u.id=t.user_id and not u.is_blocked
 where t.user_id=any(p_user_ids) and (case when t.app_surface is not null then
   private.push_surface_matches(p_event,p_reference_id,p_route,t.user_id,t.app_surface)
 else
   -- Unclassified tokens have no trustworthy application destination for an
   -- actionable notification. Ordinary customer reminders retain their reach
   -- for customers without any staff/driver or known non-customer installation.
   p_event in ('campaign','reorder_reminder','cart_reminder','referral_rewarded','credit_issued','tier_promoted')
   and u.role='customer' and not exists(select from public.drivers d where d.profile_id=t.user_id)
   and not exists(select from public.merchant_staff s where s.profile_id=t.user_id)
   and not exists(select from public.push_tokens sibling where sibling.user_id=t.user_id and sibling.app_surface in ('restaurant','driver'))
   and private.push_surface_matches(p_event,p_reference_id,p_route,t.user_id,'customer') end);
$$;

create function public.scoped_push_retry_targets(p_attempt_ids uuid[])
returns table(attempt_id uuid,message_id uuid,token text,user_id uuid,expo_project_id uuid)
language sql stable security definer set search_path='' as $$
 select a.id,m.id,t.token,t.user_id,t.expo_project_id
 from public.push_attempts a join public.push_messages m on m.id=a.message_id
 cross join lateral public.scoped_push_targets(m.event,m.order_id,m.route,array[a.recipient_user_id]) t
 where a.id=any(p_attempt_ids) and a.status='processing' and m.expires_at>statement_timestamp()
   and t.token=a.token_snapshot and t.id=a.push_token_id;
$$;
revoke all on function public.scoped_push_targets(text,uuid,text,uuid[]),public.scoped_push_retry_targets(uuid[])
 from public,anon,authenticated;
grant execute on function public.scoped_push_targets(text,uuid,text,uuid[]),public.scoped_push_retry_targets(uuid[]) to service_role;

-- Preserve the table that caused a loyalty notification on dual-role accounts.
do $migration$
declare def text:=pg_get_functiondef('public.notify_loyalty_tier_change()'::regprocedure);
 anchor text:='''event'', ''tier_promoted'', ''orderId'', v_uid::text,';
begin
 if strpos(def,anchor)=0 then raise exception 'Unknown loyalty push producer'; end if;
 execute replace(def,anchor,'''event'', ''tier_promoted'', ''route'', case TG_TABLE_NAME when ''driver_loyalty'' then ''/tier'' else ''/rewards'' end,');
end;
$migration$;
notify pgrst,'reload schema';
