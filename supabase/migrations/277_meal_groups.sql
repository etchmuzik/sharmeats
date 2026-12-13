-- Ephemeral meal requests, never an order or a shared payment session.
-- Only the host can read other participants' choices. The opaque code
-- grants permission to contribute to one specific food restaurant.
create table private.meal_groups (
  invite uuid primary key default gen_random_uuid(),
  host_id uuid not null unique references auth.users(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  collected_by uuid,
  revision bigint not null default 0,
  expires_at timestamptz not null default (now() + interval '2 hours')
);
create table private.meal_requests (
  invite uuid not null references private.meal_groups(invite) on delete cascade,
  participant uuid not null references auth.users(id) on delete cascade,
  choices jsonb not null check (jsonb_typeof(choices)='array' and jsonb_array_length(choices) between 1 and 12 and octet_length(choices::text)<=32768),
  created_at timestamptz not null default now(),
  primary key(invite, participant)
);
create index meal_groups_expiry on private.meal_groups(expires_at);
alter table private.meal_groups enable row level security;
alter table private.meal_requests enable row level security;
revoke all on private.meal_groups, private.meal_requests from public, anon, authenticated;

-- Revision follows actual changes, including withdrawal by account deletion
-- via the participant FK. An identical retry must not invalidate host review.
create function private.meal_request_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update private.meal_groups set revision=revision+1
    where invite=case when tg_op='DELETE' then old.invite else new.invite end
      and collected_by is null;
  return null;
end;
$$;
revoke all on function private.meal_request_changed() from public, anon, authenticated;
create trigger meal_request_changed after insert or update or delete on private.meal_requests
  for each row execute function private.meal_request_changed();

create function public.meal_group(
  p_action text, p_invite uuid default null, p_restaurant uuid default null,
  p_choices jsonb default null, p_revision bigint default null, p_attempt uuid default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  room private.meal_groups;
  entry jsonb;
  extra jsonb;
  quantities jsonb;
  chosen_ids uuid[];
  guest_count int;
  result jsonb;
begin
  if actor is null or p_action is null or p_action not in ('mine','create','open','send','withdraw','collect','close') then
    raise exception 'GROUP_UNAVAILABLE';
  end if;
  -- Supabase anonymous sessions have a uid and the authenticated role.
  -- Recheck both account records, including for an already-issued token.
  -- Keep removal available to the original author after access is revoked.
  if p_action not in ('withdraw','close') and not exists (
    select 1 from auth.users a join public.users u on u.id=a.id
    where a.id=actor and a.is_anonymous is false and u.is_blocked is false
  ) then
    raise exception 'GROUP_UNAVAILABLE';
  end if;
  if p_action = 'create' then
    if not exists(select 1 from public.restaurants r where r.id = p_restaurant and
       r.is_active and r.vertical_id = 'food' and public.user_can_view_vertical(actor, r.vertical_id)) then
      raise exception 'GROUP_UNAVAILABLE';
    end if;
    delete from private.meal_groups where host_id=actor and (expires_at<=now() or collected_by is not null);
    insert into private.meal_groups(host_id,restaurant_id) values(actor,p_restaurant)
      on conflict(host_id) do nothing;
  end if;

  if p_action in ('create','mine') then
    select * into room from private.meal_groups where host_id=actor and expires_at>now() for update;
    if not found then return null; end if;
    if p_action='create' and room.restaurant_id<>p_restaurant then raise exception 'GROUP_UNAVAILABLE'; end if;
  else
    select * into room from private.meal_groups where invite=p_invite and expires_at>now() for update;
    if not found then raise exception 'GROUP_UNAVAILABLE'; end if;
  end if;

  -- A lost response can only be recovered by the same host and attempt.
  if room.collected_by is not null then
    if room.host_id=actor and p_action='collect' and room.collected_by=p_attempt then
      return jsonb_build_object('collected',true);
    end if;
    if p_action='mine' then return null; end if;
    raise exception 'GROUP_UNAVAILABLE';
  end if;
  if p_action='close' and room.host_id=actor then
    delete from private.meal_groups where invite=room.invite;
    return null;
  end if;
  -- A loss of menu access must not trap a guest's dietary instructions.
  -- Only delete their own request, and never return the room on this path.
  if p_action='withdraw' then
    if room.host_id=actor then raise exception 'GROUP_UNAVAILABLE'; end if;
    delete from private.meal_requests where invite=room.invite and participant=actor;
    return null;
  end if;
  if p_action='close' or not exists(select 1 from public.restaurants r where r.id=room.restaurant_id
      and r.is_active and r.vertical_id='food' and public.user_can_view_vertical(actor, r.vertical_id)) then
    raise exception 'GROUP_UNAVAILABLE';
  end if;
  if p_action='send' then
    if room.host_id=actor then raise exception 'GROUP_UNAVAILABLE'; end if;
    if jsonb_typeof(p_choices) is distinct from 'array' then raise exception 'INVALID_SELECTION'; end if;
    if octet_length(p_choices::text)>32768 or jsonb_array_length(p_choices) not between 1 and 12 then
      raise exception 'INVALID_SELECTION';
    end if;
    -- Only menu references and meal-level instructions. Never copy the
    -- account, cart metadata, address, payment or delivery instructions.
    for entry in select jsonb_array_elements(p_choices) loop
      if jsonb_typeof(entry) is distinct from 'object' then raise exception 'INVALID_SELECTION'; end if;
      if (entry - array['item','quantity','extras','note','alerts','recipe']) <> '{}'::jsonb
         or jsonb_typeof(entry->'item') is distinct from 'string'
         or jsonb_typeof(entry->'quantity') is distinct from 'number'
         or (entry->>'quantity') !~ '^[1-9][0-9]?$'
         or jsonb_typeof(entry->'recipe') is distinct from 'string' or length(entry->>'recipe')=0
         or jsonb_typeof(entry->'extras') is distinct from 'array'
         or jsonb_typeof(entry->'alerts') is distinct from 'array'
         or jsonb_typeof(entry->'note') is distinct from 'string' or length(entry->>'note')>500
      then raise exception 'INVALID_SELECTION'; end if;

      -- Fail with the same application error for malformed or missing UUIDs.
      if (entry->>'item') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then
        raise exception 'INVALID_SELECTION';
      end if;
      if not exists(select 1 from public.menu_items i
        where i.id=(entry->>'item')::uuid and i.restaurant_id=room.restaurant_id
          and public.item_in_stock(i) and not coalesce(i.requires_prescription,false))
        or not (entry->'alerts' <@ '["nuts","gluten","dairy","shellfish","eggs","soy","spicy","sesame"]'::jsonb)
        or jsonb_array_length(entry->'alerts')<>(select count(distinct a) from jsonb_array_elements_text(entry->'alerts') a)
      then raise exception 'INVALID_SELECTION'; end if;

      -- Keep quantities per meal and reject options from other dishes.
      quantities := '{}'::jsonb;
      chosen_ids := '{}'::uuid[];
      for extra in select jsonb_array_elements(entry->'extras') loop
        if jsonb_typeof(extra) is distinct from 'array' then raise exception 'INVALID_SELECTION'; end if;
        if jsonb_array_length(extra)<>2 or jsonb_typeof(extra->0) is distinct from 'string'
           or (extra->>0) !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
           or jsonb_typeof(extra->1) is distinct from 'number' or (extra->>1) !~ '^[1-9][0-9]?$'
           or quantities ? (extra->>0)
        then raise exception 'INVALID_SELECTION'; end if;
        quantities := quantities || jsonb_build_object(extra->>0,extra->1);
        chosen_ids := array_append(chosen_ids,(extra->>0)::uuid);
      end loop;
      if cardinality(chosen_ids)>0 and exists (
        select 1 from private.cart_modifier_amounts((entry->>'item')::uuid,chosen_ids,quantities) m
        where m.adjusted or m.unavailable or cardinality(m.kept_ids)<>cardinality(chosen_ids)
      ) then raise exception 'INVALID_SELECTION'; end if;
    end loop;
    select count(*) into guest_count from private.meal_requests where invite=room.invite and participant<>actor;
    if guest_count>=10 then raise exception 'GROUP_FULL'; end if;
    insert into private.meal_requests as prior(invite, participant, choices) values(room.invite,actor,p_choices)
      on conflict(invite,participant) do update set choices=excluded.choices where prior.choices<>excluded.choices;
    select * into room from private.meal_groups where invite=p_invite;
  end if;

  if p_action='collect' then
    if p_attempt is null or room.host_id<>actor or room.revision is distinct from p_revision then raise exception 'GROUP_CHANGED'; end if;
    if not exists(select 1 from private.meal_requests where invite=room.invite) then raise exception 'GROUP_CHANGED'; end if;
    -- Exactly one host can finish this revision. The original snapshot stays
    -- on screen until the client knows whether collection succeeded.
    update private.meal_groups set collected_by=p_attempt where invite=room.invite;
    delete from private.meal_requests where invite=room.invite;
    return jsonb_build_object('collected',true);
  end if;
  select jsonb_build_object('invite',room.invite,'restaurant',room.restaurant_id,
    'host',room.host_id=actor,'revision',room.revision,'expires',room.expires_at,
    'requests',coalesce(jsonb_agg(m.choices order by m.created_at, m.participant),'[]'::jsonb))
    into result from private.meal_requests m
    where m.invite=room.invite and (room.host_id=actor or m.participant=actor);
  return result;
end;
$$;
revoke all on function public.meal_group(text,uuid,uuid,jsonb,bigint,uuid) from public, anon;
grant execute on function public.meal_group(text,uuid,uuid,jsonb,bigint,uuid) to authenticated;

-- Expiry is enforced on every read, including while the scheduler is down.
select cron.schedule('sharmeats-expire-meal-groups','*/10 * * * *',
  'delete from private.meal_groups where expires_at <= now()');
