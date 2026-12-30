-- Private links that give a driver or a restaurant login to its owner.
--
-- An admin makes the link; the old password stops working at once. The page
-- behind the link asks for a new password only when its button is pressed, so
-- a chat preview can't use it up and no password is ever in a message.
-- One link belongs to one login and one driver or restaurant. It ends at the
-- first sign-in, after three days, after five openings, or when it is
-- cancelled or replaced. Only a hash of it is stored. It approves nobody.
-- Undo: scripts/rollback-328-login-links.sql.
set local lock_timeout='3s';

create table private.login_links (
  id bigint generated always as identity primary key,
  profile_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('driver','restaurant')),
  record_id uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp()+interval '3 days',
  openings int not null default 0,
  opened_at timestamptz,
  ended_at timestamptz
);
create unique index login_links_one_open on private.login_links(profile_id) where ended_at is null;
alter table private.login_links enable row level security;
revoke all on private.login_links from public, anon, authenticated;

alter table private.admin_record_log drop constraint admin_record_log_action_check;
alter table private.admin_record_log add constraint admin_record_log_action_check
  check (action in ('edited','deleted','hidden','restored','login_made','login_link','login_shown','login_cancelled'));

-- One row per restaurant meant that once its login was removed, no new one
-- could be made for it at the counter.
alter table private.on_the_spot_onboardings drop constraint on_the_spot_onboardings_pkey,
  add constraint on_the_spot_onboardings_pkey primary key (restaurant_id, owner_profile_id);

-- A login that belongs to this driver, or works for this restaurant, and to
-- nobody with more rights. Switched off, blocked and deleted ones don't count.
create function private.login_belongs(p_kind text, p_record uuid, p_profile uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(case p_kind
    when 'driver' then private.partner_login(p_profile,array['driver'])
      and exists(select from public.drivers where id=p_record and profile_id=p_profile and is_active)
      and not private.is_removed('driver',p_record)
    when 'restaurant' then private.partner_login(p_profile,array['merchant_staff'])
      and exists(select from public.merchant_staff where restaurant_id=p_record and profile_id=p_profile)
      and not private.is_removed('restaurant',p_record)
  end, false)
$$;

create function private.login_link_open(p_link private.login_links) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_link.ended_at is null and p_link.expires_at>clock_timestamp() and p_link.openings<5
    and private.login_belongs(p_link.kind,p_link.record_id,p_link.profile_id)
    and exists(select from auth.users where id=p_link.profile_id
      and (last_sign_in_at is null or last_sign_in_at<p_link.created_at))
$$;

-- The check the admin-accounts function makes before it touches any login.
create function public.require_login_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
end $$;

-- Called as the admin, right before the password changes. p_token_hash null
-- means the password is shown to the admin instead of a link being made. A
-- driver has one login, so p_profile_id may be null for them. Returns whose
-- password to change.
create function public.admin_begin_login(p_kind text, p_record_id uuid, p_profile_id uuid, p_token_hash text, p_new boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  if p_kind='driver' and p_profile_id is null then
    select d.profile_id into p_profile_id from public.drivers d where d.id=p_record_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('login:'||p_profile_id,0));
  if p_profile_id is null or p_profile_id=auth.uid() or not private.login_belongs(p_kind,p_record_id,p_profile_id) then
    raise exception 'NOT_ELIGIBLE' using errcode='23514';
  end if;
  update private.login_links set ended_at=clock_timestamp() where profile_id=p_profile_id and ended_at is null;
  -- Changing a password leaves phones that are signed in as they are.
  delete from auth.sessions where user_id=p_profile_id;
  if p_token_hash is not null then
    insert into private.login_links(profile_id,kind,record_id,token_hash,created_by)
      values(p_profile_id,p_kind,p_record_id,p_token_hash,auth.uid());
  end if;
  if p_new then perform private.log_admin_change('login_made',case p_kind when 'driver' then 'driver' else 'restaurant_login' end,
    case p_kind when 'driver' then p_record_id else p_profile_id end); end if;
  perform private.log_admin_change(case when p_token_hash is null then 'login_shown' else 'login_link' end,
    case p_kind when 'driver' then 'driver' else 'restaurant_login' end,
    case p_kind when 'driver' then p_record_id else p_profile_id end);
  return p_profile_id;
end $$;

create function public.admin_cancel_login_link(p_profile_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare link private.login_links;
begin
  perform private.require_admin_with_code();
  update private.login_links set ended_at=clock_timestamp() where profile_id=p_profile_id and ended_at is null returning * into link;
  if not found then return false; end if;
  perform private.log_admin_change('login_cancelled',case link.kind when 'driver' then 'driver' else 'restaurant_login' end,
    case link.kind when 'driver' then link.record_id else link.profile_id end);
  return true;
end $$;

-- Only the partner-start function calls this. One statement decides and counts,
-- so two presses at the same moment can't pass the limit.
create function public.open_login_link(p_token_hash text)
returns table(profile_id uuid, kind text, display_name text, login text)
language plpgsql security definer set search_path = '' as $$
declare link private.login_links;
begin
  select * into link from private.login_links l where l.token_hash=p_token_hash for update;
  if not found or not private.login_link_open(link) then return; end if;
  update private.login_links l set openings=l.openings+1, opened_at=coalesce(l.opened_at,clock_timestamp()) where l.id=link.id;
  return query select u.id, link.kind,
      coalesce((select d.name from public.drivers d where link.kind='driver' and d.id=link.record_id),
               (select r.name from public.restaurants r where link.kind='restaurant' and r.id=link.record_id),''),
      u.email::text
    from auth.users u where u.id=link.profile_id;
end $$;

-- Who has signed in, and where their link stands. No link, hash or password.
create function public.admin_login_status(p_kind text)
returns table(record_id uuid, profile_id uuid, signed_in_at timestamptz, link_state text, link_expires_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return query
    select who.record_id, who.profile_id, u.last_sign_in_at,
      case when l.id is null then null
        when not private.login_link_open(l) then
          case when u.last_sign_in_at>=l.created_at then 'used' when l.ended_at is not null then 'cancelled' else 'expired' end
        when l.opened_at is null then 'sent' else 'opened' end,
      l.expires_at
    from (select d.id as record_id, d.profile_id from public.drivers d where p_kind='driver'
          union all select s.restaurant_id, s.profile_id from public.merchant_staff s where p_kind='restaurant') who
    join auth.users u on u.id=who.profile_id
    left join lateral (select * from private.login_links k where k.profile_id=who.profile_id and k.record_id=who.record_id
      order by k.id desc limit 1) l on true;
end $$;

revoke all on function private.login_belongs(text,uuid,uuid), private.login_link_open(private.login_links) from public, anon, authenticated;
revoke all on function public.require_login_admin(), public.admin_begin_login(text,uuid,uuid,text,boolean),
  public.admin_cancel_login_link(uuid), public.admin_login_status(text) from public, anon;
grant execute on function public.require_login_admin(), public.admin_begin_login(text,uuid,uuid,text,boolean),
  public.admin_cancel_login_link(uuid), public.admin_login_status(text) to authenticated;
revoke all on function public.open_login_link(text) from public, anon, authenticated;
grant execute on function public.open_login_link(text) to service_role;
notify pgrst,'reload schema';
