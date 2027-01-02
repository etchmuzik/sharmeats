-- Read-only successors to the capped lists in 273, 326 and 334.
-- Keep the old signatures working for dashboards already open during rollout.
-- Undo after restoring the previous dashboard: scripts/rollback-350-partner-queue-pages.sql.
set local lock_timeout = '3s';

create function public.admin_partner_inquiries_page(p_include_closed boolean, p_page integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  return (
    with rows as materialized (
      select p.id, p.kind, p.contact_name, p.phone, p.area, p.status, p.created_at,
        case p.status when 'new' then 1 when 'contacted' then 2 else 3 end as priority
      from private.partner_inquiries p where p_include_closed or p.status <> 'closed'
    ), page as (
      select r.*, (select count(*) from private.partner_inquiries o where o.phone=r.phone and o.id<>r.id) as same_number
      from rows r order by priority, created_at, id limit 25 offset 25::bigint * greatest(p_page,0)
    )
    select jsonb_build_object('total',count(*),'waiting',count(*) filter(where status='new'),
      'items',(select coalesce(jsonb_agg(to_jsonb(p)-'priority' order by priority,created_at,id),'[]') from page p))
    from rows
  );
end $$;

-- Pending claims can be reached directly from KYC, including claims outside the old limit.
create function public.admin_claims_page(p_status text, p_page integer, p_restaurant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  if coalesce(p_status,'') not in ('pending','approved','rejected','withdrawn') then
    raise exception 'INVALID_STATUS' using errcode='23514';
  end if;
  return (
    with claims as materialized (
      select c.id as claim_id, c.status, c.created_at, c.decided_at, c.decision_reason,
        u.email as claimant_email, c.contact_name, c.contact_phone, c.claimant_role, c.note,
        r.id as restaurant_id, r.name as restaurant_name, r.zone as restaurant_zone,
        r.address as restaurant_address, r.phone as listing_phone, r.place_id as listing_place_id,
        r.is_active as restaurant_is_active,
        exists(select from public.merchant_staff s where s.restaurant_id=r.id) as restaurant_has_staff
      from public.restaurant_claims c join public.restaurants r on r.id=c.restaurant_id
      left join public.users u on u.id=c.profile_id
      where c.status=p_status and (p_restaurant_id is null or c.restaurant_id=p_restaurant_id)
    ), page as (
      select * from claims order by created_at,claim_id limit 25 offset 25::bigint * greatest(p_page,0)
    )
    select jsonb_build_object('total',(select count(*) from claims),
      'items',coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object(
        'shown',private.is_shown_closed(p.restaurant_id),
        'review',case when p_status='pending' then public.claim_review_status(p.claim_id) end
      ) order by created_at,claim_id),'[]')) from page p
  );
end $$;

-- Classify before paging. Order across both kinds by the time waiting, with a
-- stable identity tie-break. A count always describes the entire selected queue.
create function public.admin_partner_board_page(p_page integer, p_kind text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare papers_first boolean; auto_open boolean;
begin
  perform private.require_admin_with_code();
  papers_first := private.partner_switch('driver_papers_first');
  auto_open := private.partner_switch('partners_open_themselves');
  return (
    with shops as materialized (
      select r.id,r.name,r.vertical_id as service,r.zone as area,r.phone,r.is_active as visible,
        r.is_open as open,r.created_at as since,private.is_shown_closed(r.id) as shown_closed,
        private.opening_missing(r) as missing,
        r.vertical_id='food' and s.restaurant_id is not null and s.stopped_at is null and auto_open as opens_itself,
        coalesce(s.held,'{}') as held,s.ready_since,s.opened_at,s.stopped_why,
        private.papers_seen_at('restaurant',r.id) as papers_seen_at,private.partner_documents_ready(r.id,'restaurant') as papers_checked,
        (select count(*) from private.menu_files f where f.restaurant_id=r.id and f.used_at is null) as menu_files,
        exists(select from public.merchant_staff m join auth.users a on a.id=m.profile_id where m.restaurant_id=r.id and a.last_sign_in_at is not null) as signed_in
      from public.restaurants r left join private.self_opening s on s.restaurant_id=r.id
      where (r.onboarding_status='submitted' or s.opened_at>now()-interval '60 days')
        and r.merchant_type='third_party' and not private.is_removed('restaurant',r.id)
        and not exists(select from private.sample_shops y where y.restaurant_id=r.id)
        and (p_kind is null or (p_kind='restaurant' and r.id=p_id))
    ), drivers as materialized (
      select d.id,d.name,d.phone,d.vehicle,d.plate,d.is_active as active,d.is_verified as approved,
        private.driver_can_work(d.profile_id) as can_work,d.created_at as since,
        private.partner_documents_ready(d.id,'driver') as papers_checked,private.papers_seen_at('driver',d.id) as papers_seen_at,
        private.driver_paper_refused(d.id) as paper_refused,
        exists(select from (
          select distinct on (k.doc_type) k.status from public.kyc_documents k
          where k.subject_type='driver' and k.subject_id=d.id order by k.doc_type,k.created_at desc,k.id desc
        ) latest where status='pending') as papers_waiting,
        exists(select from public.driver_applications a where a.phone=private.partner_mobile(d.phone) and a.status='rejected') as rejected_before,
        exists(select from auth.users a where a.id=d.profile_id and a.last_sign_in_at is not null) as signed_in
      from public.drivers d where not private.is_removed('driver',d.id)
        and (p_kind is null or (p_kind='driver' and d.id=p_id))
    ), grouped as materialized (
      -- See placeShop and placeDriver for the matching operator instructions.
      select 'restaurant' as kind,id,since,to_jsonb(s) as item,
        case when shown_closed then case when cardinality(missing)>0 then 'them' else 'you' end
          when visible then 'ready' when stopped_why='hidden' then 'off'
          when menu_files>0 and 'dishes'=any(missing) then 'you'
          when cardinality(missing)>0 then 'them'
          when service<>'food' or cardinality(held)>0 or not opens_itself then 'you'
          else 'ready' end as turn
      from shops s
      union all
      select 'driver',id,since,to_jsonb(d),
        case when not active then 'off' when paper_refused then 'them' when papers_waiting then 'you'
          when approved and can_work then case when papers_checked or papers_seen_at is not null then 'ready' else 'unseen' end
          when rejected_before and not approved then 'you'
          when not papers_checked and papers_seen_at is null and papers_first then 'them' else 'you' end
      from drivers d
    ), page as (
      select *,array_position(array['you','unseen','them','ready','off'],turn) as priority
      from grouped order by priority,since,kind,id limit 25 offset 25::bigint * greatest(p_page,0)
    )
    select jsonb_build_object(
      'switches',jsonb_build_object('partners_open_themselves',auto_open,'driver_papers_first',papers_first,
        'cook_papers_first',private.partner_switch('cook_papers_first')),
      'total',(select count(*) from grouped),
      'counts',(select coalesce(jsonb_object_agg(turn,n),'{}') from (select turn,count(*) n from grouped group by turn) totals),
      'items',(select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'turn',turn,'record',item) order by priority,since,kind,id),'[]') from page),
      'cooks_waiting',(select count(*) from private.kitchen_providers where status='pending'),
      'claims_waiting',(select count(*) from public.restaurant_claims where status='pending'),
      'applications_waiting',(select count(*) from public.driver_applications where status in ('new','contacted','needs_info')),
      'calls_waiting',(select count(*) from private.partner_inquiries where status='new'),
      'unfinished',(select coalesce(jsonb_agg(jsonb_build_object('kind',j.kind,'name',j.details->>'name','shop',j.details->>'shop',
        'phone',j.phone,'since',j.created_at) order by j.created_at,j.id),'[]')
        from private.partner_joins j where j.finished_at is null and j.created_at<now()-interval '10 minutes')
    )
  );
end $$;

revoke all on function public.admin_partner_board_page(integer,text,uuid),
  public.admin_partner_inquiries_page(boolean,integer),public.admin_claims_page(text,integer,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.admin_partner_board_page(integer,text,uuid),
  public.admin_partner_inquiries_page(boolean,integer),public.admin_claims_page(text,integer,uuid) to authenticated;
notify pgrst,'reload schema';
