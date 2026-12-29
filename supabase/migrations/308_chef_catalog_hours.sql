-- The customer catalog is shared by all supported app versions. Keep a cook's
-- meal card and private workspace intact when chef hours are missing or closed.
-- Only advertise the capability, never expose the rota. Per-visit availability
-- and the locked checkout decision remain authoritative for a requested time.
create or replace function public.kitchen_catalog() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'providers', coalesce((select jsonb_agg(
        to_jsonb(p) || jsonb_build_object('offers_chef', p.offers_chef and exists (
          select from private.kitchen_chef_hours h
          where h.provider_id = p.id and (
            exists (select from jsonb_array_elements(h.weekly) w where jsonb_array_length(w) > 0)
            or exists (
              select from jsonb_array_elements(h.overrides) d
              cross join lateral jsonb_array_elements(d->'windows') slot
              where (d->>'date')::date + (slot->>'end')::integer * interval '1 minute'
                > statement_timestamp() at time zone 'Africa/Cairo'
            )
          )
        )) order by p.name, p.id)
      from private.kitchen_provider_cards p join private.kitchen_providers profile using(id) where p.status = 'approved'
        and private.kitchen_account_enabled(profile.owner_id)), '[]'::jsonb),
    'batches', coalesce((select jsonb_agg(to_jsonb(b) order by b.ready_at, b.id)
      from private.kitchen_batch_cards b join private.kitchen_providers p on p.id = b.provider_id
      where p.status = 'approved' and p.offers_meals and private.kitchen_account_enabled(p.owner_id) and not b.closed
        and b.cutoff_at > statement_timestamp() and b.portions_left > 0), '[]'::jsonb))
$$;
