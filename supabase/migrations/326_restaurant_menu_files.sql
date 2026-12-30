-- A restaurant can hand over its menu as it is: a PDF or several photos (Etch, Dec 30).
--
-- * Files live in the private bucket menu-files, at
--   <who sent it>/<restaurant id, or "new" before the application>/<file>.
-- * Only that restaurant's own logins and an authorised admin can open them.
-- * A file counts once the menu-files function has looked at its first bytes and
--   recorded it here. The browser cannot write this table.
-- * Files sent before there is a restaurant join it when the login is linked:
--   on applying, or when a claim is approved.
-- * Nothing here touches a menu. Dishes are typed or pasted by a person, checked
--   against the file, and saved through import_merchant_menu.
--
-- Undo: scripts/rollback-326-restaurant-menu-files.sql (keeps the files).
set local lock_timeout = '3s';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('menu-files', 'menu-files', false, 20 * 1024 * 1024,
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf']::text[])
on conflict (id) do update
set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table private.menu_files (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid references public.restaurants(id) on delete set null,
  uploaded_by uuid references public.users(id) on delete set null,
  storage_path text not null unique,
  kind text not null check (kind in ('photo', 'pdf')),
  file_name text not null check (length(btrim(file_name)) between 1 and 120),
  bytes bigint not null check (bytes between 1 and 20971520),
  created_at timestamptz not null default clock_timestamp(),
  -- Set by an admin once the dishes were made from this file.
  used_at timestamptz,
  used_by uuid references public.users(id) on delete set null
);
create index menu_files_restaurant on private.menu_files (restaurant_id);
create index menu_files_sender on private.menu_files (uploaded_by);
create index menu_files_used_by on private.menu_files (used_by) where used_by is not null;
alter table private.menu_files enable row level security;
revoke all on table private.menu_files from public, anon, authenticated;

-- The rule of require_partner_admin() as a yes or no, for use in a policy.
create function private.menu_admin(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(p_user = auth.uid(), false)
    and private.partner_login(p_user, array['admin'])
    and (not public.has_verified_mfa_factor(p_user) or coalesce(public.auth_aal(), '') = 'aal2')
$$;

-- Owners and managers, and someone who is still signing up. Kitchen staff can look, not send.
create function private.menu_sender(p_user uuid, p_target text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case when p_target = 'new'
    then private.partner_login(p_user, array['customer'])
      or exists (select from public.merchant_staff s where s.profile_id = p_user and s.staff_role in ('owner', 'manager'))
         and private.partner_login(p_user, array['merchant_staff'])
    else private.partner_login(p_user, array['merchant_staff'])
      and exists (select from public.merchant_staff s where s.profile_id = p_user
                   and s.restaurant_id::text = p_target and s.staff_role in ('owner', 'manager'))
  end
$$;
revoke all on function private.menu_admin(uuid) from public, anon, authenticated;
revoke all on function private.menu_sender(uuid, text) from public, anon, authenticated;

-- Asked by the storage policies. The name is the path inside the bucket.
create function public.can_add_menu_file(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare part text[] := string_to_array(p_name, '/');
begin
  if auth.uid() is null or part[1] is distinct from auth.uid()::text
     or p_name !~ '^[0-9a-f-]{36}/(new|[0-9a-f-]{36})/[0-9a-f-]{36}[.](jpg|png|webp|heic|pdf)$' then
    return false;
  end if;
  if private.menu_admin(auth.uid()) then
    return exists (select from public.restaurants r where r.id::text = part[2]);
  end if;
  -- 20 files count for a restaurant; a few more leave room for one that is being replaced.
  return private.menu_sender(auth.uid(), part[2])
    and (select count(*) from storage.objects o
          where o.bucket_id = 'menu-files' and starts_with(o.name, part[1] || '/' || part[2] || '/')) < 30;
end $$;

create function public.can_read_menu_file(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare f private.menu_files%rowtype;
begin
  if auth.uid() is null then return false; end if;
  if private.menu_admin(auth.uid()) then return true; end if;
  select * into f from private.menu_files where storage_path = p_name;
  if f.restaurant_id is not null then return public.is_merchant_staff(f.restaurant_id); end if;
  -- Not recorded yet, or its sender has no restaurant yet.
  return split_part(p_name, '/', 1) = auth.uid()::text and (f.id is null or f.uploaded_by = auth.uid());
end $$;
revoke all on function public.can_add_menu_file(text) from public, anon;
revoke all on function public.can_read_menu_file(text) from public, anon;
grant execute on function public.can_add_menu_file(text) to authenticated;
grant execute on function public.can_read_menu_file(text) to authenticated;

-- No update and no delete policy: a sent file is never overwritten, and removing
-- one goes through the menu-files function.
create policy "menu_files_add" on storage.objects for insert to authenticated
  with check (bucket_id = 'menu-files' and public.can_add_menu_file(name));
create policy "menu_files_read" on storage.objects for select to authenticated
  using (bucket_id = 'menu-files' and public.can_read_menu_file(name));

-- ---------------------------------------------------------------------------
-- Called by the menu-files function only, after it has checked the bytes.
-- ---------------------------------------------------------------------------
create function public.record_menu_file(p_actor uuid, p_path text, p_name text, p_kind text, p_bytes bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  part text[] := string_to_array(p_path, '/');
  target uuid; f private.menu_files%rowtype; is_admin boolean;
begin
  if p_actor is null or part[1] is distinct from p_actor::text or coalesce(array_length(part, 1), 0) <> 3 then
    raise exception 'NOT_AUTHORIZED' using errcode = '23514';
  end if;
  if not exists (select from storage.objects where bucket_id = 'menu-files' and name = p_path) then
    raise exception 'FILE_NOT_FOUND' using errcode = '23514';
  end if;
  -- Same lock as the trigger that links earlier files, so none falls in between.
  perform pg_advisory_xact_lock(hashtextextended('menu-files:' || p_actor::text, 0));
  is_admin := private.partner_login(p_actor, array['admin']);
  if part[2] = 'new' then
    select s.restaurant_id into target from public.merchant_staff s
     where s.profile_id = p_actor and s.staff_role in ('owner', 'manager') order by s.restaurant_id limit 1;
  else
    target := part[2]::uuid;
  end if;
  if not (is_admin and target is not null) and not private.menu_sender(p_actor, part[2]) then
    raise exception 'NOT_AUTHORIZED' using errcode = '23514';
  end if;
  if target is not null then
    perform pg_advisory_xact_lock(hashtextextended('menu-files:' || target::text, 0));
  end if;

  -- A retry, or the same photo picked twice, is the same file: its name comes from its content.
  select m.* into f from private.menu_files m
   where split_part(split_part(m.storage_path, '/', 3), '.', 1) = split_part(part[3], '.', 1)
     and (m.storage_path = p_path or (target is not null and m.restaurant_id = target)
          or (target is null and m.restaurant_id is null and m.uploaded_by = p_actor))
   order by m.storage_path = p_path desc limit 1;
  if found then
    return jsonb_build_object('id', f.id, 'path', f.storage_path);
  end if;

  if (select count(*) from private.menu_files m where case when target is null
        then m.restaurant_id is null and m.uploaded_by = p_actor else m.restaurant_id = target end) >= 20 then
    raise exception 'MENU_FILES_FULL' using errcode = '23514';
  end if;
  insert into private.menu_files (restaurant_id, uploaded_by, storage_path, kind, file_name, bytes)
  values (target, p_actor, p_path, p_kind,
          coalesce(nullif(left(btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:][:space:]<>]+', ' ', 'g')), 120), ''), 'menu'), p_bytes)
  returning * into f;
  return jsonb_build_object('id', f.id, 'path', f.storage_path);
end $$;

create function public.forget_menu_file(p_id uuid) returns void
language sql security definer set search_path = '' as $$
  delete from private.menu_files where id = p_id
$$;
revoke all on function public.record_menu_file(uuid, text, text, text, bigint) from public, anon, authenticated;
revoke all on function public.forget_menu_file(uuid) from public, anon, authenticated;
grant execute on function public.record_menu_file(uuid, text, text, text, bigint) to service_role;
grant execute on function public.forget_menu_file(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- For the restaurant.
-- ---------------------------------------------------------------------------
create function public.my_menu_files(p_restaurant_id uuid default null)
returns table (id uuid, file_name text, kind text, storage_path text, created_at timestamptz, used boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED' using errcode = '23514'; end if;
  if p_restaurant_id is not null and not public.is_merchant_staff(p_restaurant_id)
     and not private.menu_admin(auth.uid()) then
    raise exception 'NOT_AUTHORIZED' using errcode = '23514';
  end if;
  return query select m.id, m.file_name, m.kind, m.storage_path, m.created_at, m.used_at is not null
    from private.menu_files m
   where case when p_restaurant_id is null then m.restaurant_id is null and m.uploaded_by = auth.uid()
              else m.restaurant_id = p_restaurant_id end
   order by m.created_at, m.id;
end $$;

-- Says which stored file to delete, if the caller may remove it. Once dishes were
-- made from a file it stays, as the record of the prices the restaurant gave us.
create function public.menu_file_to_remove(p_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare f private.menu_files%rowtype;
begin
  select * into f from private.menu_files where private.menu_files.id = p_id;
  if not found or not coalesce(private.menu_admin(auth.uid()) or case when f.restaurant_id is null
       then f.uploaded_by = auth.uid() else private.menu_sender(auth.uid(), f.restaurant_id::text) end, false) then
    raise exception 'FILE_NOT_FOUND' using errcode = '23514';
  end if;
  if f.used_at is not null then raise exception 'MENU_FILE_USED' using errcode = '23514'; end if;
  return f.storage_path;
end $$;
revoke all on function public.my_menu_files(uuid) from public, anon;
revoke all on function public.menu_file_to_remove(uuid) from public, anon;
grant execute on function public.my_menu_files(uuid) to authenticated;
grant execute on function public.menu_file_to_remove(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- For the team.
-- ---------------------------------------------------------------------------
create function public.admin_menu_files(p_restaurant_id uuid default null)
returns table (id uuid, restaurant_id uuid, restaurant_name text, visible boolean, stage text, sender uuid,
               file_name text, kind text, storage_path text, bytes bigint, created_at timestamptz, used_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return query
    select m.id, r.id, r.name, coalesce(r.is_active, false),
           case when m.restaurant_id is not null then r.onboarding_status
                when c.restaurant_id is not null then 'claim' else 'not_applied' end,
           m.uploaded_by, m.file_name, m.kind, m.storage_path, m.bytes, m.created_at, m.used_at
      from private.menu_files m
      left join public.restaurant_claims c on m.restaurant_id is null and c.profile_id = m.uploaded_by and c.status = 'pending'
      left join public.restaurants r on r.id = coalesce(m.restaurant_id, c.restaurant_id)
     where (p_restaurant_id is null or r.id = p_restaurant_id)
       and (m.restaurant_id is not null or m.uploaded_by is not null)
     order by m.created_at, m.id;
end $$;

create function public.admin_mark_menu_files(p_ids uuid[], p_used boolean) returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  perform public.require_partner_admin();
  if p_used is null then raise exception 'DECISION_REQUIRED' using errcode = '23514'; end if;
  update private.menu_files m
     set used_at = case when p_used then coalesce(m.used_at, now()) end,
         used_by = case when p_used then coalesce(m.used_by, auth.uid()) end
   where m.id = any (p_ids);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.admin_menu_files(uuid) from public, anon;
revoke all on function public.admin_mark_menu_files(uuid[], boolean) from public, anon;
grant execute on function public.admin_menu_files(uuid) to authenticated;
grant execute on function public.admin_mark_menu_files(uuid[], boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Files sent before the application follow their sender into the restaurant.
-- A problem here is a warning: it must never stop someone from signing up.
-- ---------------------------------------------------------------------------
create function private.link_menu_files() returns trigger
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if new.staff_role not in ('owner', 'manager') then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('menu-files:' || new.profile_id::text, 0));
  update private.menu_files set restaurant_id = new.restaurant_id
   where uploaded_by = new.profile_id and restaurant_id is null;
  get diagnostics n = row_count;
  if n > 0 then
    perform private.feed('📎 ' || private.feed_shop(new.restaurant_id) || ': menu came with the sign-up ('
      || n || case when n = 1 then ' file)' else ' files)' end, '/menu-files/');
  end if;
  return null;
exception when others then
  raise warning 'menu files were not linked: %', sqlstate;
  return null;
end $$;
revoke all on function private.link_menu_files() from public, anon, authenticated;
create trigger link_menu_files after insert on public.merchant_staff
  for each row execute function private.link_menu_files();

-- One line in the Telegram feed, like a document. Never the file's own name.
create function private.menu_file_feed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.feed('📎 Menu ' || case new.kind when 'pdf' then 'PDF' else 'photo' end || ' uploaded by '
    || case when new.restaurant_id is null then 'someone still signing up' else private.feed_shop(new.restaurant_id) end, '/menu-files/');
  return null;
exception when others then
  raise warning 'menu file alert failed: %', sqlstate;
  return null;
end $$;
revoke all on function private.menu_file_feed() from public, anon, authenticated;
create trigger menu_file_feed after insert on private.menu_files
  for each row execute function private.menu_file_feed();

-- A listing with a menu file is not an empty one: Delete hides it, so the files
-- keep their restaurant. The rest of migration 324's function stays as it was.
do $migration$
declare
  src text := pg_get_functiondef('private.restaurant_delete_facts(uuid)'::regprocedure);
  anchor text := $a$or exists(select from public.menu_items where restaurant_id=p_id)$a$;
begin
  if (length(src) - length(replace(src, anchor, ''))) / length(anchor) <> 1 then raise exception 'Unexpected delete check'; end if;
  execute replace(src, anchor, anchor || $b$
      or exists(select from private.menu_files where restaurant_id=p_id)$b$);
end $migration$;

notify pgrst, 'reload schema';
