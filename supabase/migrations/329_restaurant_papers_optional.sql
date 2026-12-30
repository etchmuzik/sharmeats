-- Restaurants can join, be approved and open without business papers.
--
-- One setting decides: platform_settings.restaurant_papers_required. It starts
-- on, so this migration changes nothing by itself: the admin turns it off on
-- the Onboarding page, and on again the same way, with no release. A missing
-- setting counts as on.
--
-- Turned on again, the three-paper rule of 295 holds for every new approval and
-- publication. A restaurant that customers already see without all its papers
-- can still close and open, so nobody is shut out by the change. Checkout and
-- running orders never read papers.
--
-- Unchanged: the admin's own approval, the authority check on a claim, accepted
-- terms, payout details, a login, a priced menu and the map pin. Papers already
-- sent stay private. An owner may add them at any time, before or after opening,
-- and the admin reviews them then. Riders, cooks and chefs
-- keep their own rules. Nothing here shows or opens a restaurant.
-- Undo: scripts/rollback-329-restaurant-papers.sql.
set local lock_timeout='3s';

insert into public.platform_settings(key,value) values('restaurant_papers_required','true'::jsonb)
  on conflict (key) do nothing;

create function private.restaurant_papers_required() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value<>'false'::jsonb from public.platform_settings where key='restaurant_papers_required'),true)
$$;
revoke all on function private.restaurant_papers_required() from public,anon,authenticated;

-- The restaurants that were already visible when papers were asked for again.
create table private.restaurant_papers_excused(
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  excused_at timestamptz not null default now()
);
revoke all on private.restaurant_papers_excused from public,anon,authenticated;

-- Inside the publication guard the stored row is still the old one: this lets a
-- visible restaurant open again, but not a hidden one be shown.
create function private.restaurant_papers_missing(p_restaurant_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.restaurant_papers_required()
    and not private.partner_documents_ready(p_restaurant_id,'restaurant')
    and not exists(select from private.restaurant_papers_excused e join public.restaurants r on r.id=e.restaurant_id
      where r.id=p_restaurant_id and r.is_active)
$$;
revoke all on function private.restaurant_papers_missing(uuid) from public,anon,authenticated;

create function public.admin_set_restaurant_papers_required(p_required boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  if p_required is null then raise exception 'DECISION_REQUIRED' using errcode='23514'; end if;
  -- One change at a time.
  lock table private.restaurant_papers_excused in share row exclusive mode;
  if p_required and not private.restaurant_papers_required() then
    insert into private.restaurant_papers_excused(restaurant_id)
      select r.id from public.restaurants r
      where r.is_active and r.vertical_id='food' and r.merchant_type='third_party'
        and not private.partner_documents_ready(r.id,'restaurant')
      on conflict do nothing;
  end if;
  insert into public.platform_settings(key,value) values('restaurant_papers_required',to_jsonb(p_required))
    on conflict (key) do update set value=excluded.value;
end $$;
revoke all on function public.admin_set_restaurant_papers_required(boolean) from public,anon;
grant execute on function public.admin_set_restaurant_papers_required(boolean) to authenticated;

-- One exact line changes in each function, whatever else a newer version holds.
-- Anything unexpected stops the migration instead of overwriting it.
do $patch$
declare
  step record; src text;
begin
  for step in select * from (values
    ('private.assert_partner_ready(public.restaurants)',
     $a$if not private.partner_documents_ready(venue.id,'restaurant') then$a$,
     $b$if private.restaurant_papers_missing(venue.id) then$b$),
    ('public.admin_decide_restaurant_claim(uuid,boolean,text)',
     $a$if (select count(*) from jsonb_each(public.claim_review_status(c.id)->'docs') d where d.value='"approved"'::jsonb)<3 then$a$,
     $b$if private.restaurant_papers_required()
    and (select count(*) from jsonb_each(public.claim_review_status(c.id)->'docs') d where d.value='"approved"'::jsonb)<3 then$b$),
    ('public.claim_review_status(uuid)',
     $a$'verified',v.claim_id is not null,$a$,
     $b$'verified',v.claim_id is not null,
    'docs_required',private.restaurant_papers_required(),$b$),
    ('public.partner_onboarding_checklist(uuid)',
     $a$'docs_approved', (select$a$,
     $b$'docs_required', private.restaurant_papers_required(),
    'docs_approved', (select$b$)
  ) as change(signature,was,becomes) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if (length(src)-length(replace(src,step.was,'')))<>length(step.was) then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,step.was,step.becomes);
  end loop;
end $patch$;

-- Who is asking, for the person who approves. Without papers, a call to the
-- restaurant is what shows that an owner is real, so this gives the applicant's
-- own details, and the number on any other listing with the same name.
create function public.admin_partner_applicant(p_restaurant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare venue public.restaurants%rowtype;
begin
  perform public.require_partner_admin();
  select * into venue from public.restaurants where id=p_restaurant_id;
  if not found then raise exception 'RESTAURANT_NOT_FOUND' using errcode='23514'; end if;
  return coalesce((
    select jsonb_build_object('name',nullif(btrim(u.display_name),''),'role',s.staff_role,
      'email',case when a.email not like '%@owners.sharmeats.online' then a.email end)
    from public.merchant_staff s join auth.users a on a.id=s.profile_id join public.users u on u.id=s.profile_id
    where s.restaurant_id=venue.id and s.staff_role in ('owner','manager')
    order by (s.staff_role='owner') desc,s.profile_id limit 1),'{}'::jsonb)
  || jsonb_build_object(
    'mobile',public.admin_partner_contact(venue.id),
    'phone',venue.phone,
    'payout_holder',venue.payout_holder,
    'checked_in_person',exists(select from private.on_the_spot_onboardings o where o.restaurant_id=venue.id),
    'same_name',coalesce((select jsonb_agg(jsonb_build_object('name',r.name,'phone',r.phone)) from (
      select x.name,x.phone from public.restaurants x where x.id<>venue.id and x.vertical_id='food'
        and regexp_replace(lower(x.name),'[^[:alnum:]]+','','g')=regexp_replace(lower(venue.name),'[^[:alnum:]]+','','g')
      order by x.id limit 3) r),'[]'::jsonb));
end $$;
revoke all on function public.admin_partner_applicant(uuid) from public,anon;
grant execute on function public.admin_partner_applicant(uuid) to authenticated;

-- Papers can follow once a restaurant is open. This only lists them; it blocks nothing.
create function public.admin_restaurants_missing_papers()
returns table(restaurant_id uuid,name text,zone text,phone text,approved integer,waiting integer)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_partner_admin();
  return query
    select r.id,r.name,r.zone::text,r.phone,d.approved,d.waiting
    from public.restaurants r cross join lateral (
      select (count(*) filter (where k.status='approved'))::integer as approved,
             (count(*) filter (where k.status='pending'))::integer as waiting
      from (select distinct on (doc_type) doc_type,status::text as status from public.kyc_documents
        where subject_type::text='restaurant' and subject_id=r.id and doc_type in ('commercial_reg','tax_card','food_license')
        order by doc_type,created_at desc,id desc) k) d
    where r.is_active and r.vertical_id='food' and r.merchant_type='third_party' and d.approved<3
    order by r.name,r.id;
end $$;
revoke all on function public.admin_restaurants_missing_papers() from public,anon;
grant execute on function public.admin_restaurants_missing_papers() to authenticated;

notify pgrst,'reload schema';
