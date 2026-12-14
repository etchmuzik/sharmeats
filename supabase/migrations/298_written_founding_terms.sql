-- Applies only to a new, still private application with evidence recorded
-- before publication. No historical rate, order or agreement is inferred.
create table private.founding_agreements (
  restaurant_id uuid primary key references public.restaurants(id),
  evidence_reference text not null check(length(btrim(evidence_reference)) between 6 and 120),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  starts_on date,
  ends_before date,
  transitioned_at timestamptz,
  check ((starts_on is null) = (ends_before is null))
);
alter table private.founding_agreements enable row level security;
revoke all on private.founding_agreements from public,anon,authenticated;

create function public.admin_record_founding_agreement(p_restaurant_id uuid, p_reference text)
returns void language plpgsql security definer set search_path='' as $$
declare r public.restaurants;
begin
  perform public.require_partner_admin();
  perform private.require_ops_capability('manage_finance');
  select * into r from public.restaurants where id=p_restaurant_id for update;
  if not found or r.merchant_type is distinct from 'third_party' or r.is_active is not false
     or r.is_open is not false or r.onboarding_status is distinct from 'submitted'
     or r.commission_pct is distinct from 15 or r.founding_rate_until is not null
     or exists(select from public.orders where restaurant_id=r.id)
     or exists(select from public.restaurant_loyalty where restaurant_id=r.id and commission_discount_pct<>0)
  then raise exception 'INELIGIBLE_AGREEMENT' using errcode='23514'; end if;
  if p_reference is null or length(btrim(p_reference)) not between 6 and 120 then
    raise exception 'REFERENCE_REQUIRED' using errcode='23514';
  end if;
  insert into private.founding_agreements(restaurant_id,evidence_reference,recorded_by)
    values (r.id,btrim(p_reference),auth.uid()) on conflict do nothing;
  if not found and not exists(select from private.founding_agreements
      where restaurant_id=r.id and evidence_reference=btrim(p_reference)) then
    raise exception 'AGREEMENT_ALREADY_RECORDED' using errcode='23514';
  end if;
end $$;
revoke all on function public.admin_record_founding_agreement(uuid,text) from public,anon;
grant execute on function public.admin_record_founding_agreement(uuid,text) to authenticated;

create function public.admin_founding_recorded() returns setof uuid
language plpgsql stable security definer set search_path='' as $$
begin
  perform public.require_partner_admin();
  return query select restaurant_id from private.founding_agreements where transitioned_at is null;
end $$;
revoke all on function public.admin_founding_recorded() from public,anon;
grant execute on function public.admin_founding_recorded() to authenticated;

create function private.start_founding_window() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  start_day date := (statement_timestamp() at time zone 'Africa/Cairo')::date;
  end_day date := (start_day + interval '3 months')::date;
begin
  update private.founding_agreements set starts_on=start_day,ends_before=end_day
    where restaurant_id=new.id and starts_on is null;
  if found then
    if new.merchant_type is distinct from 'third_party' or new.onboarding_status is distinct from 'approved'
       or new.commission_pct is distinct from 15 or new.founding_rate_until is not null then
      raise exception 'AGREEMENT_REVIEW_REQUIRED' using errcode='23514';
    end if;
    new.commission_pct:=12;
    new.founding_rate_until:=end_day;
  end if;
  return new;
end $$;
revoke all on function private.start_founding_window() from public,anon,authenticated;
create trigger start_founding_window before update of is_active on public.restaurants
for each row when (new.is_active and not old.is_active) execute function private.start_founding_window();

-- A signed window is distinct from a historic rate or a loyalty discount.
-- The order snapshot switches on the Cairo boundary even if cron is delayed.
create or replace function public.stamp_order_commission_pct() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.commission_pct_snapshot is null then
    select r.commission_pct + case when a.ends_before=r.founding_rate_until
       and a.ends_before<=(statement_timestamp() at time zone 'Africa/Cairo')::date
       and a.transitioned_at is null and r.merchant_type='third_party'
       and r.commission_pct+coalesce(l.commission_discount_pct,0)=12 then 3 else 0 end
      into new.commission_pct_snapshot
      from public.restaurants r left join private.founding_agreements a on a.restaurant_id=r.id
      left join public.restaurant_loyalty l on l.restaurant_id=r.id
     where r.id=new.restaurant_id;
  end if;
  return new;
end $$;

create function private.finish_founding_windows() returns integer
language plpgsql security definer set search_path='' as $$
declare changed integer;
begin
  with due as (
    update public.restaurants r set commission_pct=r.commission_pct+3,founding_rate_until=null
    from private.founding_agreements a left join public.restaurant_loyalty l on l.restaurant_id=a.restaurant_id
    where a.restaurant_id=r.id and r.merchant_type='third_party'
      and r.commission_pct+coalesce(l.commission_discount_pct,0)=12
      and a.ends_before=r.founding_rate_until and a.transitioned_at is null
      and a.ends_before<=(statement_timestamp() at time zone 'Africa/Cairo')::date
    returning r.id
  )
  update private.founding_agreements a set transitioned_at=now() from due where due.id=a.restaurant_id;
  get diagnostics changed = row_count;
  return changed;
end $$;
revoke all on function private.finish_founding_windows() from public,anon,authenticated;

-- Recalculate the loyalty delta against the locked row so a concurrent
-- transition cannot be undone by a stale cursor. Keep the existing job.
do $$
declare
  body text := pg_get_functiondef('public.loyalty_tier_sweep()'::regprocedure);
  old_expr text := 'v_rec.base_commission + v_prev_discount';
begin
  if array_length(string_to_array(body,old_expr),1) is distinct from 2 then
    raise exception 'Unknown loyalty_tier_sweep definition';
  end if;
  execute replace(body,old_expr,'commission_pct + v_prev_discount');
  if to_regclass('cron.job') is not null then
    if exists(select from cron.job where jobname='sharmeats-finish-founding-windows') then
      raise exception 'Check existing founding job';
    end if;
    perform cron.schedule('sharmeats-finish-founding-windows','0 * * * *','select private.finish_founding_windows();');
  end if;
end $$;
notify pgrst,'reload schema';
