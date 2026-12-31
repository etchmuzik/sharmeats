-- Private links that give a driver or a restaurant login to its owner.
--
-- The password changes in one place only: the transaction in which an admin
-- makes or cancels the link. Opening the link changes nothing, so a slow or
-- repeated opening can never bring an old password back, and two open pages
-- show the same one. The password is worked out from the link's secret and a
-- salt kept here, so neither the link's secret nor the password is stored.
-- One link belongs to one login and one driver or restaurant. It ends at the
-- first sign-in, after three days, or when it is cancelled or replaced. It
-- approves nobody. Undo: scripts/rollback-328-login-links.sql.
set local lock_timeout='3s';

create table private.login_links (
  id bigint generated always as identity primary key,
  profile_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('driver','restaurant')),
  record_id uuid not null,
  -- sha256 of what partner-start sends, which is itself sha256 of the secret.
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  salt bytea, -- gone once the link has ended
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp()+interval '3 days',
  openings int not null default 0,
  opened_at timestamptz,
  ended_at timestamptz,
  check (ended_at is not null or salt is not null)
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
  select p_link.ended_at is null and p_link.expires_at>clock_timestamp() and p_link.openings<20
    and private.login_belongs(p_link.kind,p_link.record_id,p_link.profile_id)
    and exists(select from auth.users where id=p_link.profile_id
      and (last_sign_in_at is null or last_sign_in_at<p_link.created_at))
$$;

create function private.sha256_hex(p text) returns text
language sql immutable set search_path = '' as $$ select encode(sha256(convert_to(p,'UTF8')),'hex') $$;

-- Twenty random bytes as something to read off a screen, like hkmp-4827-wxyz:
-- small letters without vowels or l, digits without 0 and 1, about 46 bits.
create function private.readable_password(p bytea) returns text
language sql immutable strict set search_path = '' as $$
  select string_agg(case when i between 4 and 7 then substr('23456789',get_byte(p,8+i-4)%8+1,1)
      else substr('bcdfghjkmnpqrstvwxyz',(get_byte(p,k)*256+get_byte(p,k+1))%20+1,1) end
    || case when i in (3,7) then '-' else '' end, '' order by i)
  from (select i, case when i<4 then i*2 else 12+(i-8)*2 end as k from generate_series(0,11) i) x
$$;

-- The same hash Supabase Auth makes, written in the caller's transaction.
create function private.set_login_password(p_profile uuid, p_password text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update auth.users set encrypted_password=extensions.crypt(p_password,extensions.gen_salt('bf',10)), updated_at=now() where id=p_profile;
  -- Changing a password leaves phones that are signed in as they are.
  delete from auth.sessions where user_id=p_profile;
end $$;

-- The check the admin-accounts function makes before it touches any login.
create function public.require_login_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
end $$;

-- Makes a new login for a driver or a restaurant, all in one transaction: ends
-- older links, changes the password, ends open sessions, writes the log.
-- With p_link the secret is that of a link to send, otherwise the password
-- itself, for someone standing next to the admin. A driver has one login, so
-- p_profile_id may be null for them.
create function public.admin_begin_login(p_kind text, p_record_id uuid, p_profile_id uuid, p_link boolean, p_new boolean)
returns table(profile_id uuid, login text, secret text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  who uuid := p_profile_id;
  token text := encode(extensions.gen_random_bytes(20),'hex');
  link_salt bytea := extensions.gen_random_bytes(32);
  proof text := private.sha256_hex(token);
  password text := private.readable_password(extensions.hmac(convert_to(proof,'UTF8'),link_salt,'sha256'));
  log_kind text := case p_kind when 'driver' then 'driver' else 'restaurant_login' end;
begin
  perform private.require_admin_with_code();
  if p_kind='driver' and who is null then
    select d.profile_id into who from public.drivers d where d.id=p_record_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('login:'||who,0));
  if who is null or who=auth.uid() or not private.login_belongs(p_kind,p_record_id,who) then
    raise exception 'NOT_ELIGIBLE' using errcode='23514';
  end if;
  update private.login_links l set ended_at=clock_timestamp(), salt=null where l.profile_id=who and l.ended_at is null;
  perform private.set_login_password(who,password);
  if p_link then
    insert into private.login_links(profile_id,kind,record_id,token_hash,salt,created_by)
      values(who,p_kind,p_record_id,private.sha256_hex(proof),link_salt,auth.uid());
  end if;
  if p_new then perform private.log_admin_change('login_made',log_kind,case p_kind when 'driver' then p_record_id else who end); end if;
  perform private.log_admin_change(case when p_link then 'login_link' else 'login_shown' end,log_kind,
    case p_kind when 'driver' then p_record_id else who end);
  return query select who, u.email::text, case when p_link then token else password end from auth.users u where u.id=who;
end $$;

-- Cancelling a link that nobody has signed in with also ends the password it
-- showed, so a link that went to the wrong person is worth nothing.
create function public.admin_cancel_login_link(p_profile_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare link private.login_links;
begin
  perform private.require_admin_with_code();
  perform pg_advisory_xact_lock(hashtextextended('login:'||p_profile_id,0));
  select * into link from private.login_links where profile_id=p_profile_id and ended_at is null for update;
  if not found then return false; end if;
  if not exists(select from auth.users where id=p_profile_id and last_sign_in_at>=link.created_at) then
    perform private.set_login_password(p_profile_id,private.readable_password(extensions.gen_random_bytes(20)));
  end if;
  update private.login_links set ended_at=clock_timestamp(), salt=null where id=link.id;
  perform private.log_admin_change('login_cancelled',case link.kind when 'driver' then 'driver' else 'restaurant_login' end,
    case link.kind when 'driver' then link.record_id else link.profile_id end);
  return true;
end $$;

-- Only the partner-start function calls this, with sha256 of the link's secret.
-- It changes no password. The row lock makes it wait for a cancel or a newer
-- login that is under way, and then it finds the link ended. If the password
-- was changed by any other road, it says the link has ended rather than show
-- one that doesn't work.
create function public.open_login_link(p_proof text)
returns table(kind text, display_name text, login text, password text)
language plpgsql security definer set search_path = '' as $$
declare link private.login_links; found_password text;
begin
  select * into link from private.login_links l where l.token_hash=private.sha256_hex(p_proof) for update;
  if not found or not private.login_link_open(link) then return; end if;
  found_password := private.readable_password(extensions.hmac(convert_to(p_proof,'UTF8'),link.salt,'sha256'));
  if not exists(select from auth.users u where u.id=link.profile_id
      and u.encrypted_password=extensions.crypt(found_password,u.encrypted_password)) then return; end if;
  update private.login_links l set openings=l.openings+1, opened_at=coalesce(l.opened_at,clock_timestamp()) where l.id=link.id;
  return query select link.kind,
      coalesce((select d.name from public.drivers d where link.kind='driver' and d.id=link.record_id),
               (select r.name from public.restaurants r where link.kind='restaurant' and r.id=link.record_id),''),
      u.email::text, found_password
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

revoke all on function private.login_belongs(text,uuid,uuid), private.login_link_open(private.login_links), private.sha256_hex(text),
  private.readable_password(bytea), private.set_login_password(uuid,text) from public, anon, authenticated;
revoke all on function public.require_login_admin(), public.admin_begin_login(text,uuid,uuid,boolean,boolean),
  public.admin_cancel_login_link(uuid), public.admin_login_status(text) from public, anon;
grant execute on function public.require_login_admin(), public.admin_begin_login(text,uuid,uuid,boolean,boolean),
  public.admin_cancel_login_link(uuid), public.admin_login_status(text) to authenticated;
revoke all on function public.open_login_link(text) from public, anon, authenticated;
grant execute on function public.open_login_link(text) to service_role;
notify pgrst,'reload schema';
