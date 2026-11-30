-- A missing deadline means the existing manual stock decision is indefinite.
alter table public.modifier_options add column restock_at timestamptz;
alter table public.modifier_options add constraint modifier_options_restock_check
  check (restock_at is null or (not is_available and isfinite(restock_at)));
create index modifier_options_restock_due_idx on public.modifier_options(restock_at)
  where restock_at is not null;

-- A PostgREST computed field on each visible row. Cart repair and final
-- placement use the same database clock and predicate as catalog reads.
create function public.option_in_stock(public.modifier_options)
returns boolean language sql stable security invoker set search_path = '' as $$
  select $1.is_available or coalesce($1.restock_at <= statement_timestamp(), false)
$$;
revoke all on function public.option_in_stock(public.modifier_options) from public;
grant execute on function public.option_in_stock(public.modifier_options) to anon, authenticated, service_role;

-- Existing app releases send just the first two arguments. Both manual actions
-- clear a previous deadline, including "remain sold out" on an already paused option.
drop function public.merchant_set_modifier_option_available(uuid, boolean);
create function public.merchant_set_modifier_option_available(
  p_option_id uuid, p_available boolean, p_restock_at timestamptz default null
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_available is null or (p_restock_at is not null and
      (p_available or not isfinite(p_restock_at) or p_restock_at <= statement_timestamp())) then
    raise exception 'INVALID_RESTOCK_TIME' using errcode = '23514';
  end if;
  update public.modifier_options opt set is_available = p_available, restock_at = p_restock_at
    from public.modifiers grp join public.menu_items item on item.id = grp.item_id
    where opt.id = p_option_id and opt.modifier_id = grp.id
      and public.is_merchant_staff(item.restaurant_id)
      and exists (select 1 from public.users u where u.id = auth.uid() and not u.is_blocked);
  if not found then raise exception 'OPTION_UNAVAILABLE_TO_STAFF' using errcode = '42501'; end if;
end;
$$;
revoke all on function public.merchant_set_modifier_option_available(uuid,boolean,timestamptz) from public, anon;
grant execute on function public.merchant_set_modifier_option_available(uuid,boolean,timestamptz) to authenticated;

-- Older clients select the physical boolean. Reconcile it every minute. The
-- UPDATE takes a row lock and rechecks its deadline on the newest row version
-- after a concurrent write. No captured list of IDs can revive later overrides.
create function private.restore_due_modifier_stock() returns void
language sql security invoker set search_path = '' as $$
  update public.modifier_options set is_available = true, restock_at = null
  where restock_at <= statement_timestamp()
$$;
revoke all on function private.restore_due_modifier_stock() from public, anon, authenticated;
select cron.schedule('sharmeats-restore-modifier-stock','* * * * *','select private.restore_due_modifier_stock()');

-- Patch only the predicates in the current version so as to preserve payment,
-- idempotency, scope checks and the existing share locks on selected options.
do $$
declare
  v_prepare text := pg_get_functiondef('public.prepare_cart(uuid,jsonb)'::regprocedure);
  v_place text := pg_get_functiondef('public.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[],integer)'::regprocedure);
begin
  if strpos(v_prepare, 'and mo.is_available;') = 0 or strpos(v_place,'bool_or(not o.is_available)') = 0 then
    raise exception 'Unknown modifier availability checks in checkout';
  end if;
  execute replace(v_prepare,'and mo.is_available;', 'and public.option_in_stock(mo);');
  execute replace(v_place,'bool_or(not o.is_available)', 'bool_or(not public.option_in_stock(o))');
end;
$$;
