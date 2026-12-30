-- Businesses we can't take yet leave a number, and nothing else happens.
-- An inquiry makes no account, no listing and no promise: it only waits for a
-- person to call. Restaurants, drivers, cooks and chefs keep their own flows.
-- The admin check comes from 322. Undo: scripts/rollback-327-partner-inquiries.sql.
set local lock_timeout='3s';

create table private.partner_inquiries (
  id uuid primary key default gen_random_uuid(),
  receipt_digest bytea not null unique,
  kind text not null check (kind in ('hotel_group','grocery','shop','pharmacy','meal_plan')),
  contact_name text not null check (length(contact_name) between 2 and 80),
  business_name text not null check (length(business_name) between 2 and 120),
  phone text not null,
  area text not null,
  status text not null default 'new' check (status in ('new','contacted','closed')),
  consent_at timestamptz not null,
  created_at timestamptz not null default clock_timestamp(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.users(id) on delete set null
);
create index partner_inquiries_recent on private.partner_inquiries(created_at desc);
create index partner_inquiries_phone on private.partner_inquiries(phone, created_at desc);
alter table private.partner_inquiries enable row level security;
revoke all on private.partner_inquiries from public, anon, authenticated;

-- Same shape as the rider form (310): the browser makes the private receipt
-- before the first try, so a lost reply can be retried without a second copy.
-- A receipt belongs to one request: anything else sent with it is refused, so
-- nobody is told that a request was saved when it was not.
create function public.submit_partner_inquiry(
  p_receipt text, p_kind text, p_name text, p_business text, p_phone text, p_area text, p_consent boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare digest bytea; mobile text; known private.partner_inquiries;
begin
  if p_receipt is null or p_receipt !~ '^[a-f0-9]{64}$' then raise exception 'INQUIRY_INVALID' using errcode='23514'; end if;
  digest:=sha256(convert_to(p_receipt,'UTF8'));
  perform pg_advisory_xact_lock(hashtextextended('partner-inquiry-receipt:'||encode(digest,'hex'),0));
  if length(p_phone)<=40 then mobile:=private.partner_mobile(p_phone); end if;
  select * into known from private.partner_inquiries where receipt_digest=digest;
  if found then
    if (known.kind,known.contact_name,known.business_name,known.phone,known.area)
       is distinct from (p_kind,btrim(p_name),btrim(p_business),mobile,p_area) then
      raise exception 'INQUIRY_MISMATCH' using errcode='23514';
    end if;
    return jsonb_build_object('kind',known.kind,'status',known.status);
  end if;
  if p_consent is distinct from true or mobile is null
     or p_kind is null or p_kind not in ('hotel_group','grocery','shop','pharmacy','meal_plan')
     or p_name is null or length(btrim(p_name)) not between 2 and 80 or p_name ~ '[[:cntrl:]]'
     or p_business is null or length(btrim(p_business)) not between 2 and 120 or p_business ~ '[[:cntrl:]]'
     or p_area is null or (p_area<>'other' and not exists(select from public.zones z where z.id::text=p_area)) then
    raise exception 'INQUIRY_INVALID' using errcode='23514';
  end if;
  -- Limits per number and for everyone, without trusting a client address.
  perform pg_advisory_xact_lock(hashtextextended('partner-inquiry-admission',0));
  if (select count(*) from private.partner_inquiries where phone=mobile and created_at>=now()-interval '24 hours')>=3
     or (select count(*) from private.partner_inquiries where created_at>=now()-interval '1 hour')>=60 then
    raise exception 'INQUIRY_UNAVAILABLE' using errcode='23514';
  end if;
  insert into private.partner_inquiries(receipt_digest,kind,contact_name,business_name,phone,area,consent_at)
    values(digest,p_kind,btrim(p_name),btrim(p_business),mobile,p_area,clock_timestamp());
  perform private.team_alert('partner_inquiry','New partner inquiry waiting for a call. Open https://admin.sharmeats.online/partner-inquiries/');
  return jsonb_build_object('kind',p_kind,'status','new');
end $$;

-- The private receipt is needed even to see these two words.
create function public.get_partner_inquiry_status(p_receipt text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('kind',kind,'status',status) from private.partner_inquiries
  where p_receipt ~ '^[a-f0-9]{64}$' and receipt_digest=sha256(convert_to(p_receipt,'UTF8'))
$$;

create function public.admin_partner_inquiries(p_include_closed boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  return (select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc, i.id),'[]'::jsonb) from (
    select p.id,p.kind,p.contact_name,p.business_name,p.phone,p.area,p.status,p.created_at,
      (select count(*) from private.partner_inquiries o where o.phone=p.phone and o.id<>p.id) as same_number
    from private.partner_inquiries p where coalesce(p_include_closed,false) or p.status<>'closed'
    order by p.created_at desc, p.id limit 200) i);
end $$;

create function public.admin_set_partner_inquiry(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  if p_status is null or p_status not in ('contacted','closed') then raise exception 'INQUIRY_INVALID' using errcode='23514'; end if;
  update private.partner_inquiries set status=p_status,reviewed_at=clock_timestamp(),reviewed_by=auth.uid() where id=p_id;
  if not found then raise exception 'INQUIRY_NOT_FOUND' using errcode='23514'; end if;
end $$;

revoke all on function public.submit_partner_inquiry(text,text,text,text,text,text,boolean), public.get_partner_inquiry_status(text),
  public.admin_partner_inquiries(boolean), public.admin_set_partner_inquiry(uuid,text) from public, anon, authenticated;
grant execute on function public.submit_partner_inquiry(text,text,text,text,text,text,boolean), public.get_partner_inquiry_status(text) to anon, authenticated;
grant execute on function public.admin_partner_inquiries(boolean), public.admin_set_partner_inquiry(uuid,text) to authenticated;
notify pgrst,'reload schema';
