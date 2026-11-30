-- Delivery and cash remain settled while dispatch reconciles late photo uploads.
-- Snapshot a gap once. Historical rescans and changes to dropoff preference
-- must not silently dismiss an already-open dispatch case.
create table private.delivery_photo_reviews (
  order_id uuid primary key references public.orders(id) on delete cascade,
  driver_id uuid not null references public.drivers(id),
  required_since timestamptz not null,
  photo_id uuid, -- Receipt identified at resolution, independent of future photo retention.
  alternative_source text check (alternative_source in ('customer_confirmation','reception_confirmation')),
  evidence_reference text,
  reviewed_by uuid references public.users(id),
  resolved_at timestamptz,
  check ((resolved_at is null and photo_id is null and alternative_source is null and evidence_reference is null and reviewed_by is null)
    or (resolved_at is not null and photo_id is not null and alternative_source is null and evidence_reference is null)
    or (resolved_at is not null and photo_id is null and alternative_source is not null and reviewed_by is not null
        and evidence_reference is not null and length(btrim(evidence_reference)) between 8 and 160))
);
create index delivery_photo_reviews_open_idx on private.delivery_photo_reviews(required_since) where resolved_at is null;
alter table private.delivery_photo_reviews enable row level security;
revoke all on private.delivery_photo_reviews from public,anon,authenticated;
create index if not exists orders_delivered_proof_discovery_idx on public.orders(delivered_at,id)
 where status='delivered' and fulfillment_type='platform' and assigned_driver_id is not null;
insert into public.platform_settings(key,value) values('delivery_photo_reconnect_minutes','15'::jsonb) on conflict(key) do nothing;

-- A legacy metadata row alone is insufficient; check the indexed object's
-- actual bucket/path and immutable order/driver association.
create function private.verified_delivery_photo(p_order uuid,p_driver uuid)
returns uuid language sql stable set search_path='' as $$
 select dp.id from public.delivery_proofs dp
 join storage.objects s on s.bucket_id='delivery-proof' and s.name=dp.storage_path
 join public.drivers d on d.id=dp.driver_id
 where dp.order_id=p_order and dp.driver_id=p_driver
   and dp.storage_path ~ ('^'||d.profile_id::text||'/'||p_order::text||'-[0-9]+\.(jpg|jpeg|png|webp)$')
 order by dp.captured_at,dp.id limit 1;
$$;

create function private.delivery_photo_grace() returns interval language sql stable set search_path='' as $$
 select make_interval(mins=>greatest(1,least(360,coalesce((select case when value #>> '{}' ~ '^-?[0-9]{1,9}$' then (value #>> '{}')::int end
   from public.platform_settings where key='delivery_photo_reconnect_minutes'),15))));
$$;

-- Capture future requirements at the authoritative delivery transition. This
-- survives a watchdog outage longer than the bounded historical discovery window.
create function private.capture_delivery_photo_requirement() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if private.verified_delivery_photo(new.id,new.assigned_driver_id) is null then
   insert into private.delivery_photo_reviews(order_id,driver_id,required_since)
    values(new.id,new.assigned_driver_id,new.delivered_at+private.delivery_photo_grace()) on conflict(order_id) do nothing;
 end if;
 return null;
end $$;
create trigger capture_delivery_photo_requirement after update of status,delivered_at on public.orders
 for each row when (new.status='delivered' and new.delivered_at is not null and
   (old.status is distinct from new.status or old.delivered_at is null) and new.fulfillment_type='platform' and
   new.assigned_driver_id is not null and public.delivery_proof_required(new.dropoff_preference::text))
 execute function private.capture_delivery_photo_requirement();

create function private.sync_delivery_photo_reviews() returns void
language plpgsql security definer set search_path='' as $$
declare grace interval:=private.delivery_photo_grace();
begin
 -- Inspect recent deliveries in bounded batches. Once admitted, gaps are
 -- reconciled from the open index regardless of their age.
 insert into private.delivery_photo_reviews(order_id,driver_id,required_since)
 select o.id,o.assigned_driver_id,o.delivered_at+grace from public.orders o
 where o.status='delivered' and o.fulfillment_type='platform' and o.assigned_driver_id is not null
   and o.delivered_at >= statement_timestamp()-interval '24 hours' and o.delivered_at <= statement_timestamp()-grace
   and public.delivery_proof_required(o.dropoff_preference::text)
   and not exists(select from private.delivery_photo_reviews r where r.order_id=o.id)
   and private.verified_delivery_photo(o.id,o.assigned_driver_id) is null
 order by o.delivered_at,o.id limit 200 on conflict(order_id) do nothing;

 with receipts as materialized (
  select r.order_id,private.verified_delivery_photo(r.order_id,r.driver_id) as id
  from private.delivery_photo_reviews r where r.resolved_at is null
 )
 update private.delivery_photo_reviews r set photo_id=p.id,resolved_at=clock_timestamp()
 from receipts p where r.order_id=p.order_id and r.resolved_at is null and p.id is not null;
end $$;

do $migration$
declare sync_def text:=pg_get_functiondef('private.sync_order_ops_exceptions()'::regprocedure);
 recovered text:=pg_get_functiondef('private.order_ops_recovered(uuid,text[])'::regprocedure);
 owner_def text:=pg_get_functiondef('private.assign_handoff_ops_owner()'::regprocedure);
 customer text:=pg_get_functiondef('public.get_my_order_recovery(uuid)'::regprocedure);
 history_def text:=pg_get_functiondef('public.order_ops_exception_history(uuid)'::regprocedure);
 handoff_view text:=pg_get_functiondef('private.handoff_view(private.order_handoff_issues,public.orders)'::regprocedure);
begin
 if strpos(handoff_view,'select u.role::text into role_name')=0 or strpos(sync_def,'  with symptoms as (')=0 or strpos(sync_def,'  ), candidates as (')=0 or
    strpos(recovered,'select not exists(select from private.order_handoff_issues i')=0 or
    strpos(owner_def,'''customer_unreachable'',''restaurant_closed''')=0 or
    strpos(customer,'and e.resolved_at is null')=0 or strpos(history_def,'  ) h order by 3 desc limit 100;')=0 then
    raise exception 'Unknown dispatch exception authority'; end if;
 -- Apply the same MFA-aware operator authority to the existing handoff view.
 execute replace(handoff_view,'select u.role::text into role_name','select public.auth_role()::text into role_name');
 sync_def:=replace(sync_def,'  with symptoms as (','  perform private.sync_delivery_photo_reviews();' || chr(10) || '  with symptoms as (');
 execute replace(sync_def,'  ), candidates as (','    union all
    select r.order_id,''delivery_photo_missing'',r.required_since from private.delivery_photo_reviews r where r.resolved_at is null and r.required_since<=statement_timestamp()
  ), candidates as (');
 execute replace(recovered,'select not exists(select from private.order_handoff_issues i',
   'select not exists(select from private.delivery_photo_reviews r where r.order_id=o.id and r.resolved_at is null and r.required_since<=statement_timestamp())
    and not exists(select from private.order_handoff_issues i');
 execute replace(owner_def,'''customer_unreachable'',''restaurant_closed''','''customer_unreachable'',''restaurant_closed'',''delivery_photo_missing''');
 -- Show only actionable customer recovery stages. Photo review belongs to ops.
 execute replace(customer,'and e.resolved_at is null','and e.resolved_at is null
   and exists(select from unnest(e.reasons) reason where reason in (''restaurant_confirmation'',''undispatched'',''stale_offer'',''offer_churn''))');
 execute replace(history_def,'  ) h order by 3 desc limit 100;', '    union all
    select ''delivery_photo''::text,coalesce(r.alternative_source,''uploaded_photo_verified''),r.resolved_at,u.display_name::text
    from private.delivery_photo_reviews r left join public.users u on u.id=r.reviewed_by
    where r.order_id=p_order_id and r.resolved_at is not null
  ) h order by 3 desc limit 100;');
end;
$migration$;

create function public.get_ops_delivery_photo_review(p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare r private.delivery_photo_reviews;
begin
 if coalesce(public.auth_role()::text,'') not in ('admin','dispatcher') or not exists(select from public.users u where u.id=auth.uid() and not u.is_blocked) then
   raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 select * into r from private.delivery_photo_reviews where order_id=p_order_id;
 if not found then return null; end if;
 return jsonb_build_object('order_id',r.order_id,'status',case when r.photo_id is not null then 'photo_verified'
    when r.alternative_source is not null then 'alternative_recorded' else 'awaiting_upload' end,
    'alternative_source',r.alternative_source,'evidence_reference',r.evidence_reference,'resolved_at',r.resolved_at);
end $$;

create function public.review_delivery_photo_exception(p_order_id uuid,p_episode int,p_source text,p_evidence_reference text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r private.delivery_photo_reviews; e private.order_ops_exceptions; caller uuid:=auth.uid(); role_name text;
 receipt uuid; reference text:=nullif(btrim(p_evidence_reference),'');
begin
 select public.auth_role()::text into role_name from public.users u where u.id=caller and not u.is_blocked;
 if role_name is null or role_name not in ('dispatcher','admin') then raise exception 'NOT_AUTHORIZED' using errcode='42501'; end if;
 select * into r from private.delivery_photo_reviews where order_id=p_order_id for update;
 select * into e from private.order_ops_exceptions where order_id=p_order_id for update;
 if r.order_id is null or e.order_id is null or e.episode is distinct from p_episode or not ('delivery_photo_missing'=any(e.reasons)) then
   raise exception 'EXCEPTION_CHANGED' using errcode='23514'; end if;
 if e.owner_id is distinct from caller and role_name<>'admin' then raise exception 'NOT_OWNER' using errcode='42501'; end if;
 if p_source is null or p_source not in ('check_upload','customer_confirmation','reception_confirmation') then
   raise exception 'INVALID_REVIEW_SOURCE' using errcode='23514'; end if;
 if p_source<>'check_upload' and (reference is null or length(reference) not between 8 and 160
    or reference ~ '[[:cntrl:]]') then raise exception 'EVIDENCE_REFERENCE_REQUIRED' using errcode='23514'; end if;
 if r.resolved_at is not null then
   if p_source='check_upload' or r.photo_id is not null or
      (r.alternative_source=p_source and r.reviewed_by=caller and r.evidence_reference=reference) then
     return public.get_ops_delivery_photo_review(p_order_id); end if;
   raise exception 'EXCEPTION_CHANGED' using errcode='23514';
 end if;
 if e.resolved_at is not null then raise exception 'EXCEPTION_CHANGED' using errcode='23514'; end if;
 receipt:=private.verified_delivery_photo(p_order_id,r.driver_id);
 if receipt is not null then
   update private.delivery_photo_reviews set photo_id=receipt,reviewed_by=caller,resolved_at=clock_timestamp() where order_id=p_order_id;
 elsif p_source='check_upload' then raise exception 'PHOTO_STILL_MISSING' using errcode='23514';
 else
   update private.delivery_photo_reviews set alternative_source=p_source,evidence_reference=reference,
      reviewed_by=caller,resolved_at=clock_timestamp() where order_id=p_order_id;
 end if;
 if private.order_ops_recovered(p_order_id,e.reasons) then
   update private.order_ops_exceptions set resolved_at=clock_timestamp() where order_id=p_order_id and episode=p_episode;
 end if;
 return public.get_ops_delivery_photo_review(p_order_id);
end $$;
revoke all on function private.verified_delivery_photo(uuid,uuid),private.sync_delivery_photo_reviews(),
 private.delivery_photo_grace(),private.capture_delivery_photo_requirement() from public,anon,authenticated;
revoke all on function public.get_ops_delivery_photo_review(uuid),public.review_delivery_photo_exception(uuid,int,text,text) from public,anon,authenticated;
grant execute on function public.get_ops_delivery_photo_review(uuid),public.review_delivery_photo_exception(uuid,int,text,text) to authenticated;
