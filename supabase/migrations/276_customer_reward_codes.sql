-- Recover a minted, single-use code even when the response to redemption
-- was lost. Do not expose the promo tables, other customers or campaign codes.
create or replace function public.my_reward_codes()
returns table (code text, value_egp integer)
language sql stable security definer set search_path = ''
as $$
  select p.code, p.value
    from public.promo_codes p
   where p.owner_user_id = auth.uid()
     and p.is_active and p.kind = 'fixed' and p.per_user_limit = 1
     -- Credit codes may omit the global cap. They are still owner-bound
     -- with one use per customer. Loyalty codes also carry max_uses = 1.
     and (p.max_uses is null or p.max_uses > 0)
     and p.value > 0 and p.code ~ '^(LOY|CR)-[A-Z0-9]{1,64}$'
     and (p.valid_from is null or p.valid_from <= now())
     and (p.valid_to is null or p.valid_to > now())
     and not exists (select 1 from public.promo_redemptions r where r.promo_id = p.id)
   order by p.created_at desc, p.id;
$$;
revoke all on function public.my_reward_codes() from public, anon;
grant execute on function public.my_reward_codes() to authenticated;
