-- Count whole queues, then hydrate just one page. No grants on the underlying
-- tables, no changes to approval authority. Keep the commission projection in 220.
-- Undo after restoring the previous dashboard: scripts/rollback-351-partner-review-pages.sql.
set local lock_timeout = '3s';

-- Keep a failing lookup local to its restaurant. A null review is never a pass.
-- These are the same two authoritative reads used by the previous dashboard.
create function private.partner_review_summary(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  return jsonb_build_object('id',p_id,'checklist',public.partner_onboarding_checklist(p_id),
    'applicant',public.admin_partner_applicant(p_id));
exception when others then
  return null;
end $$;
revoke all on function private.partner_review_summary(uuid) from public,anon,authenticated,service_role;

create function public.admin_onboarding_page(p_status text,p_page integer,p_restaurant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  return (
    with queue as materialized (
      select q.* from public.admin_onboarding_queue(p_status) q
      where (p_restaurant_id is null or q.id=p_restaurant_id) and not private.is_removed('restaurant',q.id)
    ), page as materialized (
      select * from queue order by created_at,id limit 25 offset 25::bigint * greatest(p_page,0)
    ), logins as (
      select l.record_id,jsonb_agg(jsonb_build_object('signed_in_at',l.signed_in_at,'link_state',l.link_state)) as people
      from public.admin_login_status('restaurant') l join page q on q.id=l.record_id group by l.record_id
    ), agreements as (
      select id from public.admin_founding_recorded() as agreement(id)
    ), files as (
      select m.restaurant_id,count(*) as total,count(*) filter(where m.used_at is null) as waiting
      from public.admin_menu_files(null) m join page q on q.id=m.restaurant_id group by m.restaurant_id
    )
    select jsonb_build_object('total',(select count(*) from queue),
      'items',coalesce(jsonb_agg(to_jsonb(q) || jsonb_build_object(
        'review',private.partner_review_summary(q.id),
        'founding',exists(select from agreements a where a.id=q.id),
        'logins',coalesce(l.people,'[]'),
        'menu_files',coalesce(f.total,0),'unused_files',coalesce(f.waiting,0),
        'docs',coalesce((select jsonb_object_agg(latest.doc_type,latest.status)
          from (select distinct on (doc_type) doc_type,status from public.kyc_documents
            where subject_type='restaurant' and subject_id=q.id order by doc_type,created_at desc,id desc) latest),'{}')
      ) order by q.created_at,q.id),'[]'))
    from page q left join logins l on q.id=l.record_id left join files f on q.id=f.restaurant_id
  );
end $$;

-- A document upload is not an applicant. Only the latest version of each
-- relevant type counts. Apply status and removal filters before total and page.
create function public.admin_kyc_page(p_waiting boolean,p_page integer,p_kind text,p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_admin_with_code();
  return (
    with latest as materialized (
      select distinct on (subject_type,subject_id,doc_type)
        id,subject_type,subject_id,doc_type,storage_path,status,review_note,created_at
      from public.kyc_documents
      where (p_kind is null or (subject_type::text=p_kind and subject_id=p_id))
        and ((subject_type='driver' and doc_type in ('national_id','driving_license','vehicle_reg'))
          or (subject_type='restaurant' and doc_type in ('commercial_reg','tax_card','food_license','pharmacy_license','pharmacist_license')))
      order by subject_type,subject_id,doc_type,created_at desc,id desc
    ), applicants as (
      select subject_type::text as kind,subject_id as id,
        coalesce(min(created_at) filter(where status='pending'),max(created_at)) as since,
        bool_or(status='pending') as photos_waiting
      from latest group by subject_type,subject_id
    ), candidates as (
      select a.*,r.is_active,r.onboarding_status,private.is_shown_closed(r.id) as shown,
        exists(select from public.restaurant_claims c where c.restaurant_id=r.id and c.status='pending') as claimed,
        d.is_verified,d.last_ping_at
      from applicants a
        left join public.restaurants r on a.kind='restaurant' and r.id=a.id
        left join public.drivers d on a.kind='driver' and d.id=a.id
      where (r.id is not null or d.id is not null) and not private.is_removed(a.kind,a.id)
    ), queue as materialized (
      select *,photos_waiting or case when kind='driver' then not is_verified and last_ping_at is null
        else shown or claimed or onboarding_status in ('submitted','rejected')
          or (is_active and onboarding_status not in ('approved','live')) end as waiting
      from candidates
    ), page as materialized (
      select * from queue where not p_waiting or waiting order by waiting desc,since,kind,id
      limit 25 offset 25::bigint * greatest(p_page,0)
    )
    select jsonb_build_object(
      'waiting',(select count(*) from queue where waiting),
      'total',(select count(*) from queue where not p_waiting or waiting),
      'items',coalesce(jsonb_agg(jsonb_build_object(
        'kind',p.kind,'id',p.id,
        'documents',(select jsonb_agg(to_jsonb(l) order by l.doc_type) from latest l
          where l.subject_id=p.id and l.subject_type::text=p.kind),
        'rider',case when p.kind='driver' then jsonb_build_object(
          'id',d.id,'name',d.name,'phone',d.phone,'vehicle',d.vehicle,'plate',d.plate,'is_verified',d.is_verified,'last_ping_at',d.last_ping_at,
          'login_ok',private.partner_login(d.profile_id,array['driver']),'documents_ok',private.partner_documents_ready(d.id,'driver'),
          'can_start',private.driver_papers_ok(d.id)) end,
        'venue',case when p.kind='restaurant' then jsonb_build_object(
          'id',r.id,'name',r.name,'phone',r.phone,'zone',r.zone,'address',r.address,
          'is_active',p.is_active,'onboarding_status',p.onboarding_status,'shown',p.shown,
          'claim',case when p.claimed then (select jsonb_build_object(
              'contact_name',c.contact_name,'claimant_role',c.claimant_role,'contact_phone',c.contact_phone)
            from public.restaurant_claims c where c.restaurant_id=p.id and c.status='pending' order by c.created_at,c.id limit 1) end,
          'review',case when not p.is_active and not p.claimed and p.onboarding_status in ('submitted','rejected')
            then private.partner_review_summary(p.id) end) end
      ) order by p.waiting desc,p.since,p.kind,p.id),'[]'))
    from page p
      left join public.drivers d on p.kind='driver' and d.id=p.id
      left join public.restaurants r on p.kind='restaurant' and r.id=p.id
  );
end $$;

revoke all on function public.admin_onboarding_page(text,integer,uuid),
  public.admin_kyc_page(boolean,integer,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_onboarding_page(text,integer,uuid),
  public.admin_kyc_page(boolean,integer,text,uuid) to authenticated;
notify pgrst,'reload schema';
