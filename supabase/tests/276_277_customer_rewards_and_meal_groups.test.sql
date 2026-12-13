-- Exercise both authenticated customer RPCs against a minimal Supabase schema.
-- Only the migration functions can see the underlying reward and request data.
\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts = on;

do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
end $$;

create schema auth;
create schema cron;
create schema private;
create function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function cron.schedule(text,text,text) returns bigint language sql as $$select 1::bigint$$;
create function public.user_can_view_vertical(uuid,text) returns boolean language sql stable as $$select $2='food'$$;
create table auth.users(id uuid primary key, is_anonymous boolean default false);
create table public.users(id uuid primary key references auth.users(id) on delete cascade, is_blocked boolean default false);
create table public.restaurants(id uuid primary key, is_active boolean, vertical_id text);
create table public.menu_items(
  id uuid primary key, restaurant_id uuid, requires_prescription boolean default false,
  is_available boolean default true, restock_at timestamptz
);
create table public.promo_codes(
  id uuid primary key default gen_random_uuid(), code text, value int, kind text, is_active boolean,
  owner_user_id uuid, per_user_limit integer, max_uses integer,
  valid_from timestamptz, valid_to timestamptz, created_at timestamptz default now()
);
create table public.promo_redemptions(promo_id uuid);
create table public.modifiers(id uuid primary key, item_id uuid, name text, sort_order int default 0, style text);
create table public.modifier_options(id uuid primary key, modifier_id uuid, name text, price_delta_egp int,
  sort_order int default 0, max_quantity int, is_available boolean default true, restock_at timestamptz);

-- Stock predicates from 233 and 248, and the per-meal quantity helper from 237.
-- Those migrations also depend on the full checkout schema.
create function public.option_in_stock(public.modifier_options)
returns boolean language sql stable security invoker set search_path = '' as $$
  select $1.is_available or coalesce($1.restock_at <= statement_timestamp(), false)
$$;
revoke all on function public.option_in_stock(public.modifier_options) from public;
create function public.item_in_stock(public.menu_items) returns boolean
language sql stable security invoker set search_path='' as $$
 select $1.is_available or coalesce($1.restock_at<=statement_timestamp(),false)
$$;
revoke all on function public.item_in_stock(public.menu_items) from public;
create function private.cart_modifier_amounts(p_item uuid, p_ids uuid[], p_quantities jsonb)
returns table(delta int, snapshots jsonb, kept_ids uuid[], prices jsonb, adjusted boolean, unavailable boolean)
language sql stable security invoker set search_path = '' as $$
  with input as (
    select case when jsonb_typeof(p_quantities) = 'object' then p_quantities else '{}'::jsonb end as counts
  ), requested as (
    select opt.id, opt.name, opt.price_delta_egp, opt.sort_order, grp.id as group_id, grp.name as group_name,
      grp.sort_order as group_sort, public.option_in_stock(opt) as available,
      case when grp.style = 'addons' and opt.price_delta_egp >= 0 then opt.max_quantity else 1 end as cap,
      case when not (input.counts ? opt.id::text) then 1
           when jsonb_typeof(input.counts->opt.id::text) = 'number' then (input.counts->>opt.id::text)::numeric
      end as requested_qty
    from public.modifier_options opt
    join public.modifiers grp on grp.id = opt.modifier_id
    cross join input
    where grp.item_id = p_item and opt.id = any(p_ids)
  ), quantities as (
    select requested.*, least(cap, greatest(1, coalesce(trunc(requested_qty), 1)))::int as qty
      from requested
  ), choices as (
    select quantities.*, price_delta_egp * qty as extended_price,
      jsonb_build_object(
        'optionId', id, 'modifierId', group_id, 'modifierName', group_name,
        'optionName', case when qty = 1 then name else qty::text || ' × ' || name end,
        'priceDeltaEgp', price_delta_egp * qty
      ) || case when qty = 1 then '{}'::jsonb else jsonb_build_object(
        'quantity', qty, 'catalogOptionName', name, 'unitPriceDeltaEgp', price_delta_egp
      ) end as snapshot
    from quantities
  )
  select coalesce(sum(extended_price) filter (where available), 0)::int,
         coalesce(jsonb_agg(snapshot order by group_sort, group_id, sort_order, id) filter (where available), '[]'::jsonb),
         coalesce(array_agg(id) filter (where available), '{}'::uuid[]),
         coalesce(jsonb_object_agg(id::text, extended_price) filter (where available), '{}'::jsonb),
         coalesce(bool_or(qty is distinct from requested_qty), false)
           or coalesce(jsonb_typeof(p_quantities) <> 'object', false)
           or exists(select from input, jsonb_object_keys(input.counts) key where not (key = any(coalesce(p_ids, '{}')::text[]))),
         coalesce(bool_or(not available), false)
    from choices;
$$;
revoke all on function private.cart_modifier_amounts(uuid,uuid[],jsonb) from public,anon,authenticated;

\ir ../migrations/276_customer_reward_codes.sql
\ir ../migrations/277_meal_groups.sql

create function pg_temp.ident(n int) returns uuid language sql immutable as
$$select md5('sharm-test-'||n)::uuid$$;
create function pg_temp.login(n int) returns void language sql as
$$ select set_config('request.jwt.claim.sub',coalesce(pg_temp.ident(n)::text,''),true)::text; $$;
create function pg_temp.check_error(expected text, action text, invite uuid default null, venue uuid default null,
  payload jsonb default null, rev bigint default null, attempt uuid default null) returns void language plpgsql as $$
begin
  begin
    perform public.meal_group(action,invite,venue,payload,rev,attempt);
    raise exception 'unexpected success for %', action;
  exception when others then
    if sqlerrm<>expected then raise exception '% expected %, got %',action,expected,sqlerrm; end if;
  end;
end $$;
-- Reproduce the customer mealRequests payload including per-meal add-ons.
create function pg_temp.choice(n int default 201, qty int default 2, note text default 'بدون بصل')
returns jsonb language sql as $$
  select jsonb_build_object(
    'item', pg_temp.ident(n), 'quantity', qty, 'note', note,
    'alerts', '["dairy","nuts"]'::jsonb,
    'extras', jsonb_build_array(jsonb_build_array(pg_temp.ident(401),2)),
    'recipe', json_build_array(
      pg_temp.ident(101), pg_temp.ident(n), 'Pizza', 120, qty, '[]'::json,
      json_build_array(json_build_array(pg_temp.ident(301), 'Toppings', pg_temp.ident(401),
        '2 × Olives', 2, 20, '[]'::json)), '[]'::json, '["dairy","nuts"]'::json, note
    )::text
  )
$$;

insert into auth.users(id) select pg_temp.ident(n) from generate_series(1,20)n;
insert into public.users(id) select pg_temp.ident(n) from generate_series(1,19)n;
update auth.users set is_anonymous=true where id=pg_temp.ident(16);
update public.users set is_blocked=true where id=pg_temp.ident(17);
update auth.users set is_anonymous=null where id=pg_temp.ident(18);
update public.users set is_blocked=null where id=pg_temp.ident(19);
insert into public.restaurants values
 (pg_temp.ident(101),true,'food'),(pg_temp.ident(102),true,'food'),(pg_temp.ident(103),true,'grocery'),(pg_temp.ident(104),false,'food');
insert into public.menu_items(id,restaurant_id,is_available,requires_prescription) values
 (pg_temp.ident(201),pg_temp.ident(101),true,false),(pg_temp.ident(202),pg_temp.ident(102),true,false),
 (pg_temp.ident(203),pg_temp.ident(101),false,false),(pg_temp.ident(204),pg_temp.ident(101),true,true);
insert into public.modifiers(id,item_id,name,style) values
 (pg_temp.ident(301),pg_temp.ident(201),'Toppings','addons'),(pg_temp.ident(302),pg_temp.ident(202),'Dips','addons');
insert into public.modifier_options(id,modifier_id,name,price_delta_egp,max_quantity,is_available) values
 (pg_temp.ident(401),pg_temp.ident(301),'Olives',10,3,true),(pg_temp.ident(402),pg_temp.ident(302),'Sauce',20,2,true),
 (pg_temp.ident(403),pg_temp.ident(301),'Cheese',10,2,false);

insert into public.promo_codes(code,value,kind,is_active,owner_user_id,per_user_limit,max_uses,valid_from,valid_to,created_at)
select code, amount, kind, active, pg_temp.ident(owner), owner_cap, cap, now()+starts*interval '1 hour', now()+ends*interval '1 hour',
  now()+amount*interval '1 second' from (values
  ('LOY-AAA111',10,'fixed',true,1,1,1,-1,1),
  ('CR-BBB222',25,'fixed',true,1,1,null,null,null),
  ('CR-OTHER',51,'fixed',true,2,1,null,null,null),
  ('LOY-USED',15,'fixed',true,1,1,1,null,null),
  ('CR-INACTIVE',10,'fixed',false,1,1,null,null,null),
  ('CR-EXPIRED',30,'fixed',true,1,1,null,null,-1),
  ('CR-FUTURE',20,'fixed',true,1,1,null,1,2),
  ('LOY-CAMPAIGN',30,'fixed',true,null,1,1,null,null),
  ('REF-MARKETING',20,'fixed',true,1,1,1,null,null),
  ('LOY-PERCENT',20,'percent',true,1,1,1,null,null),
  ('CR-MULTIPLE',20,'fixed',true,1,3,null,null,null),
  ('CR-NOCAP',20,'fixed',true,1,null,null,null,null),
  ('LOY-NONE',20,'fixed',true,1,1,0,null,null),
  ('CR-',20,'fixed',true,1,1,1,null,null)
 ) t(code,amount,kind,active,owner,owner_cap,cap,starts,ends);
insert into public.promo_redemptions select id from public.promo_codes where code='LOY-USED';

do $$
declare fn text;
begin
  foreach fn in array array['public.my_reward_codes()','public.meal_group(text,uuid,uuid,jsonb,bigint,uuid)'] loop
    assert not has_function_privilege('anon',fn,'execute');
    assert has_function_privilege('authenticated',fn,'execute');
  end loop;
  foreach fn in array array['private.meal_groups','private.meal_requests'] loop
    assert not has_table_privilege('anon',fn,'select,insert,update,delete');
    assert not has_table_privilege('authenticated',fn,'select,insert,update,delete');
    assert (select relrowsecurity from pg_class where oid=fn::regclass);
  end loop;
  assert not has_function_privilege('authenticated','private.meal_request_changed()','execute');
end $$;
set local role anon;
do $$
begin
  begin perform public.my_reward_codes(); raise exception 'anon read wallet'; exception when insufficient_privilege then null; end;
  begin perform public.meal_group('mine'); raise exception 'anon read group'; exception when insufficient_privilege then null; end;
end $$;
set local role authenticated;
do $$
declare
  host_room jsonb;
  invite uuid;
  revision bigint;
  full_menu jsonb;
  a jsonb:=pg_temp.choice();
  b jsonb:=pg_temp.choice(201,3,'other request');
  invalid jsonb;
  attempt uuid:=pg_temp.ident(501);
  got jsonb;
begin
  perform pg_temp.login(null);
  assert not exists(select from public.my_reward_codes());
  perform pg_temp.check_error('GROUP_UNAVAILABLE','mine');
  perform pg_temp.login(2);
  assert (select array_agg(code) from public.my_reward_codes())=array['CR-OTHER'];
  perform pg_temp.login(1);
  assert (select jsonb_agg(to_jsonb(r)) from public.my_reward_codes() r)
    = '[{"code":"CR-BBB222","value_egp":25},{"code":"LOY-AAA111","value_egp":10}]'::jsonb;
  raise notice 'PASS: grants, RLS, role execution, scoped wallet, validity, kind, caps and redemption exclusion';
  assert public.meal_group('mine') is null;
  perform pg_temp.check_error('GROUP_UNAVAILABLE','create',venue=>pg_temp.ident(103));
  perform pg_temp.check_error('GROUP_UNAVAILABLE','create',venue=>pg_temp.ident(104));
  host_room:=public.meal_group('create',p_restaurant=>pg_temp.ident(101));
  invite:=(host_room->>'invite')::uuid;
  assert invite is not null and (host_room->>'host')::boolean;
  -- Authenticated JWTs for anonymous, blocked, indeterminate or missing accounts.
  for n in 16..21 loop
    perform pg_temp.login(n);
    perform pg_temp.check_error('GROUP_UNAVAILABLE','mine');
    perform pg_temp.check_error('GROUP_UNAVAILABLE','create',venue=>pg_temp.ident(101));
    perform pg_temp.check_error('GROUP_UNAVAILABLE','open',invite);
    perform pg_temp.check_error('GROUP_UNAVAILABLE','send',invite,payload=>jsonb_build_array(a));
    perform pg_temp.check_error('GROUP_UNAVAILABLE','collect',invite,rev=>0,attempt=>attempt);
    perform pg_temp.check_error('GROUP_UNAVAILABLE','close',invite);
  end loop;
  raise notice 'PASS: anonymous, blocked, unknown and missing accounts cannot access meal groups';
  perform pg_temp.login(1);
  assert public.meal_group('create',p_restaurant=>pg_temp.ident(101))=host_room;
  perform pg_temp.check_error('GROUP_UNAVAILABLE','create',venue=>pg_temp.ident(102));
  perform pg_temp.check_error('GROUP_UNAVAILABLE','send',invite,payload=>jsonb_build_array(a));
  perform pg_temp.check_error('GROUP_UNAVAILABLE','withdraw',invite);
  perform pg_temp.check_error('GROUP_CHANGED','collect',invite,rev=>0,attempt=>attempt);
  perform pg_temp.login(2);
  assert public.meal_group('mine') is null;
  perform pg_temp.check_error('GROUP_UNAVAILABLE','open',pg_temp.ident(900));
  perform pg_temp.check_error('GROUP_UNAVAILABLE','close',invite);
  perform pg_temp.check_error('GROUP_CHANGED','collect',invite,rev=>0,attempt=>attempt);
  perform pg_temp.check_error('INVALID_SELECTION','send',invite,payload=>'[]'::jsonb);
  perform pg_temp.check_error('INVALID_SELECTION','send',invite,payload=>'{}'::jsonb);
  select jsonb_agg(a) into full_menu from generate_series(1,13);
  perform pg_temp.check_error('INVALID_SELECTION','send',invite,payload=>full_menu);
  foreach invalid in array array[
    'null'::jsonb, a-'item',a||'{"item":"not UUID"}',pg_temp.choice(202),pg_temp.choice(203),pg_temp.choice(204),
    a||'{"quantity":0}',a||'{"quantity":100}',a||'{"quantity":1.5}',a||'{"quantity":"1"}',
    a||'{"address":"room 100"}',a||'{"user":"test"}',a||'{"alerts":["foo"]}',a||'{"alerts":["soy","soy"]}',
    a||'{"alerts":[null]}',a||'{"extras":["abc"]}',a||'{"extras":[[null,2]]}',a||jsonb_build_object('note',repeat('x',501)),
    a||jsonb_build_object('recipe',repeat('x',32769)), a||jsonb_build_object('extras',(a->'extras')||(a->'extras')),
    jsonb_set(a,'{extras,0,1}','1.5'),jsonb_set(a,'{extras,0,1}','4'),
    jsonb_set(a,'{extras,0,0}',to_jsonb(pg_temp.ident(402))),jsonb_set(a,'{extras,0,0}',to_jsonb(pg_temp.ident(403)))
  ] loop
    perform pg_temp.check_error('INVALID_SELECTION','send',invite,payload=>jsonb_build_array(invalid));
  end loop;
  raise notice 'PASS: guest access controls, restaurant eligibility, 27 invalid request cases incl. quantities, opt-ins and cross-venue extras';
  got:=public.meal_group('send',invite,p_choices=>jsonb_build_array(a));
  assert got->'requests'=jsonb_build_array(jsonb_build_array(a)) and got->>'revision'='1' and got->>'host'='false';
  assert got=public.meal_group('send',invite,p_choices=>jsonb_build_array(a));
  perform pg_temp.login(3);
  assert public.meal_group('open',invite)->'requests'='[]'::jsonb;
  assert public.meal_group('withdraw',invite) is null;
  got:=public.meal_group('send',invite,p_choices=>jsonb_build_array(b));
  assert got->'requests'=jsonb_build_array(jsonb_build_array(b)) and got->>'revision'='2';
  assert (got-array['host','requests','revision','expires','restaurant','invite'])='{}'::jsonb;
  perform pg_temp.login(1);
  got:=public.meal_group('mine');
  assert jsonb_array_length(got->'requests')=2 and got->'requests' @> jsonb_build_array(jsonb_build_array(a),jsonb_build_array(b));
  perform pg_temp.check_error('GROUP_CHANGED','collect',invite,rev=>1,attempt=>attempt);
  perform pg_temp.login(2);
  assert public.meal_group('withdraw',invite) is null;
  assert public.meal_group('open',invite)->'requests'='[]'::jsonb;
  perform pg_temp.login(1);
  perform pg_temp.check_error('GROUP_CHANGED','collect',invite,rev=>2,attempt=>attempt);
  perform pg_temp.check_error('GROUP_CHANGED','collect',invite,rev=>3);
  assert public.meal_group('mine')->'requests'=jsonb_build_array(jsonb_build_array(b));
  got:=public.meal_group('collect',invite,p_revision=>3,p_attempt=>attempt);
  assert got='{"collected":true}'::jsonb;
  assert got=public.meal_group('collect',invite,p_revision=>3,p_attempt=>attempt);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','collect',invite,rev=>3,attempt=>gen_random_uuid());
  assert public.meal_group('mine') is null;
  perform pg_temp.login(3);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','collect',invite,rev=>3,attempt=>attempt);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','open',invite);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','send',invite,payload=>jsonb_build_array(b));
  raise notice 'PASS: host and guest isolation, missing participant no-op, withdrawal, stale revisions, idempotent collection and closed-room rejection';
  perform pg_temp.login(1);
  invite:=(public.meal_group('create',p_restaurant=>pg_temp.ident(101))->>'invite')::uuid;
  perform set_config('qa.invite',invite::text,true);
  for n in 2..11 loop
    perform pg_temp.login(n);
    perform public.meal_group('send',invite,p_choices=>jsonb_build_array(a));
  end loop;
  perform pg_temp.login(12);
  perform pg_temp.check_error('GROUP_FULL','send',invite,payload=>jsonb_build_array(a));
  perform pg_temp.login(2);
  got:=public.meal_group('send',invite,p_choices=>jsonb_build_array(b));
  assert got->>'revision'='11' and got->'requests'=jsonb_build_array(jsonb_build_array(b));
  perform pg_temp.login(1);
  assert jsonb_array_length(public.meal_group('mine')->'requests')=10;
end $$;
reset role;
update public.restaurants set is_active=false where id=pg_temp.ident(101);
set local role authenticated;
do $$
declare invite uuid:=current_setting('qa.invite')::uuid;
begin
  perform pg_temp.login(2);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','open',invite);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','send',invite,payload=>jsonb_build_array(pg_temp.choice()));
  assert public.meal_group('withdraw',invite) is null;
end $$;
reset role;
update public.restaurants set is_active=true where id=pg_temp.ident(101);
-- Simulate a revoked grant for just one still-authenticated participant.
create or replace function public.user_can_view_vertical(uuid,text) returns boolean language sql stable as
$$select $2='food' and $1<>md5('sharm-test-4')::uuid$$;
set local role authenticated;
do $$
declare invite uuid:=current_setting('qa.invite')::uuid;
begin
  perform pg_temp.login(4);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','open',invite);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','send',invite,payload=>jsonb_build_array(pg_temp.choice()));
  assert public.meal_group('withdraw',invite) is null;
  raise notice 'PASS: participant-specific access revocation still permits private withdrawal';
end $$;
reset role;
delete from auth.users where id=pg_temp.ident(3);
set local role authenticated;
do $$
declare invite uuid:=current_setting('qa.invite')::uuid;
begin
  perform pg_temp.login(1);
  assert public.meal_group('mine')->>'revision'='14';
  assert jsonb_array_length(public.meal_group('mine')->'requests')=7;
  perform pg_temp.check_error('GROUP_CHANGED','collect',invite,rev=>11,attempt=>gen_random_uuid());
  perform pg_temp.check_error('GROUP_CHANGED','collect',invite,rev=>12,attempt=>gen_random_uuid());
  perform pg_temp.check_error('GROUP_CHANGED','collect',invite,rev=>13,attempt=>gen_random_uuid());
  assert public.meal_group('close',invite) is null;
  perform pg_temp.check_error('GROUP_UNAVAILABLE','open',invite);
  invite:=(public.meal_group('create',p_restaurant=>pg_temp.ident(101))->>'invite')::uuid;
  perform set_config('qa.invite',invite::text,true);
  perform pg_temp.login(2);
  perform public.meal_group('send',invite,p_choices=>jsonb_build_array(pg_temp.choice()));
  raise notice 'PASS: guest capacity, updates while full, hidden-restaurant withdrawal, account deletion and close';
end $$;
reset role;
update private.meal_groups set expires_at=now()-interval '1 second';
set local role authenticated;
do $$
declare invite uuid:=current_setting('qa.invite')::uuid;
begin
  perform pg_temp.login(1);
  assert public.meal_group('mine') is null;
  perform pg_temp.check_error('GROUP_UNAVAILABLE','open',invite);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','collect',invite,rev=>1,attempt=>gen_random_uuid());
  perform pg_temp.login(2);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','send',invite,payload=>jsonb_build_array(pg_temp.choice()));
end $$;
reset role;
delete from private.meal_groups where expires_at<=now();
do $$
begin
  assert not exists(select from private.meal_groups);
  assert not exists(select from private.meal_requests);
  raise notice 'PASS: expiry enforcement and cascade cleanup';
end $$;
-- Losing account access must stop reads and collection, but the author
-- can still remove their own instructions and the host can close the room.
set local role authenticated;
do $$
declare invite uuid;
begin
  perform pg_temp.login(1);
  invite:=(public.meal_group('create',p_restaurant=>pg_temp.ident(101))->>'invite')::uuid;
  perform set_config('qa.invite',invite::text,true);
  perform pg_temp.login(2);
  perform public.meal_group('send',invite,p_choices=>jsonb_build_array(pg_temp.choice()));
end $$;
reset role;
update public.users set is_blocked=true where id in (pg_temp.ident(1), pg_temp.ident(2));
set local role authenticated;
do $$
declare invite uuid:=current_setting('qa.invite')::uuid;
begin
  perform pg_temp.login(1);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','mine');
  perform pg_temp.check_error('GROUP_UNAVAILABLE','collect',invite,rev=>1,attempt=>gen_random_uuid());
  perform pg_temp.login(2);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','open',invite);
  perform pg_temp.check_error('GROUP_UNAVAILABLE','close',invite);
  assert public.meal_group('withdraw',invite) is null;
end $$;
reset role;
do $$
begin
  assert not exists(select from private.meal_requests);
  assert (select revision=2 from private.meal_groups where invite=current_setting('qa.invite')::uuid);
end $$;
set local role authenticated;
do $$
begin
  perform pg_temp.login(1);
  assert public.meal_group('close',current_setting('qa.invite')::uuid) is null;
end $$;
reset role;
do $$
begin
  assert not exists(select from private.meal_groups);
  raise notice 'PASS: a blocked participant can withdraw and a blocked host can close without reading choices';
end $$;
rollback;
