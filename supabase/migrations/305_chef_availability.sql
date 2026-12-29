-- Return only a yes/no for each candidate, in input order. The booking RPCs
-- still recheck confirmed overlaps at request, quote and acceptance time.
create function public.kitchen_chef_availability(
  p_provider_id uuid, p_starts timestamptz[], p_hours integer
) returns boolean[] language plpgsql stable security definer set search_path = '' as $$
begin
  if p_hours is null or p_hours not between 1 and 24 or p_starts is null
     or cardinality(p_starts) not between 1 and 49 or array_ndims(p_starts) <> 1
     or exists (select from unnest(p_starts) t where t is null or not isfinite(t)) then
    raise exception 'INVALID_CHEF_TIMES' using errcode='22023';
  end if;
  if not private.kitchen_account_enabled(auth.uid()) or not exists (
    select from private.kitchen_providers p where p.id = p_provider_id
      and p.status = 'approved' and p.offers_chef and p.owner_id <> auth.uid()
      and private.kitchen_account_enabled(p.owner_id)
  ) then
    raise exception 'CHEF_UNAVAILABLE';
  end if;
  return array(
    select case when t > statement_timestamp()
      then private.kitchen_chef_available(p_provider_id, t, p_hours) else false end
    from unnest(p_starts) with ordinality as starts(t, pos) order by pos
  );
end;
$$;
revoke all on function public.kitchen_chef_availability(uuid,timestamptz[],integer)
  from public, anon, authenticated, service_role;
grant execute on function public.kitchen_chef_availability(uuid,timestamptz[],integer) to authenticated;
