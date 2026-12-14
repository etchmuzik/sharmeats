\set ON_ERROR_STOP on
begin;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
end $$;
create schema private;
create schema auth;
create function auth.uid() returns uuid language sql as $$select '00000000-0000-0000-0000-000000000009'::uuid$$;
create function public.require_partner_admin() returns void language plpgsql as $$begin
  if current_setting('test.admin',true) is distinct from 'on' then raise exception 'NOT_AUTHORIZED' using errcode='23514'; end if;
end $$;
create function private.require_ops_capability(text) returns void language plpgsql as $$begin
  if $1 <> 'manage_finance' then raise exception 'wrong capability'; end if;
end $$;
create table public.restaurants(id uuid primary key,merchant_type text default 'third_party',
  is_active boolean default false,is_open boolean default false,onboarding_status text default 'submitted',
  commission_pct numeric default 15,founding_rate_until date);
create table public.orders(restaurant_id uuid,commission_pct_snapshot numeric);
create table public.restaurant_loyalty(restaurant_id uuid,commission_discount_pct numeric);
create function public.loyalty_tier_sweep() returns void language plpgsql as $$begin
  -- v_rec.base_commission + v_prev_discount
end $$;
\ir ../migrations/298_written_founding_terms.sql
create trigger snapshot before insert on public.orders for each row execute function public.stamp_order_commission_pct();
do $$
declare
  venue uuid:=gen_random_uuid(); regular uuid:=gen_random_uuid(); legacy uuid:=gen_random_uuid();
  today date:=(statement_timestamp() at time zone 'Africa/Cairo')::date;
  rate numeric;
begin
  insert into restaurants(id) values(venue),(regular);
  insert into restaurants(id,commission_pct,founding_rate_until) values(legacy,12,today-5);
  begin
    perform public.admin_record_founding_agreement(venue,'written-123');
    raise exception 'unprivileged rate change';
  exception when check_violation then if sqlerrm<>'NOT_AUTHORIZED' then raise; end if; end;
  perform set_config('test.admin','on',true);
  perform public.admin_record_founding_agreement(venue,'written-123');
  perform public.admin_record_founding_agreement(venue,'written-123');
  if (select commission_pct from restaurants where id=venue)<>15 then raise exception 'premature change'; end if;
  update restaurants set is_active=true,onboarding_status='approved' where id in (venue,regular);
  if (select commission_pct from restaurants where id=regular)<>15 then raise exception 'automatic discount'; end if;
  if not exists(select from restaurants where id=venue and commission_pct=12 and founding_rate_until=(today+interval '3 months')::date) then raise exception 'wrong window'; end if;
  begin
    perform public.admin_record_founding_agreement(regular,'after-publication');
    raise exception 'retroactive founding terms';
  exception when check_violation then if sqlerrm<>'INELIGIBLE_AGREEMENT' then raise; end if; end;
  insert into orders(restaurant_id) values(venue) returning commission_pct_snapshot into rate;
  if rate<>12 then raise exception 'window not respected'; end if;
  insert into restaurant_loyalty values(venue,1);
  update private.founding_agreements set ends_before=today where restaurant_id=venue;
  update restaurants set commission_pct=11,founding_rate_until=today where id=venue;
  insert into orders(restaurant_id) values(venue) returning commission_pct_snapshot into rate;
  if rate<>14 then raise exception 'missed transition before cron'; end if;
  if private.finish_founding_windows()<>1 then raise exception 'missing transition'; end if;
  if private.finish_founding_windows()<>0 then raise exception 'duplicate rate change'; end if;
  if (select commission_pct from restaurants where id=legacy)<>12 or
     (select commission_pct from restaurants where id=venue)<>14 or
     (select count(*) from orders where commission_pct_snapshot=12)<>1 then
    raise exception 'historic or loyalty rate changed';
  end if;
end $$;
rollback;
