-- A storage upload or its confirmation may succeed after the driver's radio
-- disconnects. The immutable storage path identifies one actual capture.
create function public.confirm_uploaded_delivery_proof(p_order_id uuid,p_storage_path text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  caller uuid:=auth.uid();
  assigned uuid;
  current_status text;
  preference text;
  suffix text;
  receipt uuid;
begin
  if caller is null then raise exception 'AUTH_REQUIRED' using errcode='23514'; end if;
  if public.auth_role()::text is distinct from 'driver' then
    raise exception 'NOT_AUTHORIZED' using errcode='23514';
  end if;
  select o.assigned_driver_id,o.status::text,o.dropoff_preference::text into assigned,current_status,preference
    from public.orders o join public.drivers d on d.id=o.assigned_driver_id and d.profile_id=caller
    where o.id=p_order_id for share of o,d;
  if not found then raise exception 'NOT_ASSIGNED_DRIVER' using errcode='23514'; end if;
  if current_status not in ('out_for_delivery','delivered') then raise exception 'ORDER_NOT_AT_HANDOFF' using errcode='23514'; end if;
  suffix:=substring(p_storage_path from '-[0-9]+\.(?:jpg|jpeg|png|webp)$');
  if suffix is null or p_storage_path is distinct from caller::text||'/'||p_order_id::text||suffix then
    raise exception 'INVALID_PROOF_PATH' using errcode='23514';
  end if;
  perform 1 from storage.objects where bucket_id='delivery-proof' and name=p_storage_path for share;
  if not found then raise exception 'PROOF_UPLOAD_REQUIRED' using errcode='23514'; end if;

  insert into public.delivery_proofs(order_id,driver_id,storage_path,dropoff_preference)
    values(p_order_id,assigned,p_storage_path,preference)
    on conflict(storage_path) do nothing returning id into receipt;
  if receipt is null then
    select id into strict receipt from public.delivery_proofs
      where order_id=p_order_id and driver_id=assigned and storage_path=p_storage_path;
  end if;
  return receipt;
end $$;

-- Existing installed apps already upload first and still receive the same UUID.
create or replace function public.record_delivery_proof(p_order_id uuid,p_storage_path text)
returns uuid language sql security definer set search_path='' as $$
  select public.confirm_uploaded_delivery_proof(p_order_id,p_storage_path)
$$;
revoke all on function public.confirm_uploaded_delivery_proof(uuid,text),public.record_delivery_proof(uuid,text)
  from public,anon,authenticated;
grant execute on function public.confirm_uploaded_delivery_proof(uuid,text),public.record_delivery_proof(uuid,text)
  to authenticated,service_role;
