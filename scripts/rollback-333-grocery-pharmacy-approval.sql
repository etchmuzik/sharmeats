-- Undo 333. Run as one transaction.
-- A grocery or pharmacy that is visible is hidden, and one that was approved waits
-- for approval again, because the older guard would let it be shown with no checks.
-- How each one looked just before is saved first, in private.shop_snapshots.
-- Stays as it is: the shops, their logins and papers, their products, stock and
-- restock times, and every delivery fee. The two sample shops get back the stock
-- they had before 333. The two pharmacy licences stay accepted paper types.
-- Kept, private and read by nothing: the snapshots, papers decisions, sign-offs,
-- product reviews and the list of samples. Running 333 again picks them up.
set local lock_timeout='3s';
do $undo$
declare step record; src text;
begin
  perform private.snapshot_shops(array(select id from public.restaurants where vertical_id in ('grocery','pharmacy')),'before undoing 333');
  update public.restaurants r set is_active=false,is_open=false,onboarding_status=case when onboarding_status='approved' then 'submitted' else onboarding_status end
    where vertical_id in ('grocery','pharmacy') and (is_active or onboarding_status='approved')
      and not exists(select from private.sample_shops s where s.restaurant_id=r.id);
  for step in select * from (values
    ('private.assert_partner_ready(public.restaurants)',
     $a$if private.restaurant_papers_missing(venue.id) then$a$,
     $b$if venue.vertical_id='food' and private.restaurant_papers_missing(venue.id) then$b$),
    ('private.assert_partner_ready(public.restaurants)','',
     $b$
  if venue.vertical_id in ('grocery','pharmacy') then perform private.assert_service_ready(venue); end if;$b$),
    ('private.guard_partner_publication()',
     $a$if new.vertical_id<>'food' or new.merchant_type<>'third_party' then return new; end if;$a$,
     $b$if new.vertical_id not in ('grocery','pharmacy') and (new.vertical_id<>'food' or new.merchant_type<>'third_party') then return new; end if;$b$),
    ('private.guard_partner_publication()',
     $a$if new.onboarding_status='approved' then perform$a$,
     $b$if new.onboarding_status='approved' or new.vertical_id in ('grocery','pharmacy') then perform$b$),
    ('private.guard_partner_pin()',
     $a$and new.vertical_id='food' and new.merchant_type='third_party' then$a$,
     $b$and (new.vertical_id in ('grocery','pharmacy') or new.vertical_id='food' and new.merchant_type='third_party') then$b$),
    ('public.approve_restaurant(uuid,text,text)',
     $a$vertical_id='food' for update;$a$,$b$vertical_id in ('food','grocery','pharmacy') for update;$b$),
    ('public.partner_onboarding_checklist(uuid)','',$b$ || private.service_checklist(venue)$b$),
    ('public.admin_partner_applicant(uuid)',$a$x.vertical_id='food'$a$,$b$x.vertical_id=venue.vertical_id$b$),
    ('public.quote_delivery_fee(uuid,public.geography,integer)','',
     $b$  if v_vertical in ('grocery','pharmacy') and not private.service_fee_matches(v_vertical, v_zone) then
    raise exception 'DELIVERY_FEE_MISSING' using errcode = '23514';
  end if;

$b$),
    ('public.vertical_assignment_blockers(uuid,text)','',
     $b$  if (select is_active from public.restaurants where id = p_restaurant_id) then
    code := 'MERCHANT_VISIBLE'; detail := 'hide the merchant first'; return next;
  end if;

$b$),
    ('public.merchant_set_menu_item_available(uuid,boolean,timestamp with time zone,integer)','',
     $b$ if (p_available or p_restock_at is not null or p_duration_minutes is not null) and private.needs_product_review(venue)
   and (item.requires_prescription or not private.product_reviewed(item.id)) then
   raise exception 'PRODUCT_REVIEW_REQUIRED' using errcode='23514'; end if;
$b$)
  ) as change(signature,was,becomes) loop
    src:=pg_get_functiondef(step.signature::regprocedure);
    if (length(src)-length(replace(src,step.becomes,'')))<>length(step.becomes) then
      raise exception 'Unexpected body: %',step.signature;
    end if;
    execute replace(src,step.becomes,step.was);
  end loop;
end $undo$;
drop function public.admin_decide_service_papers(text,text[]);
drop function public.admin_service_readiness();
drop function public.admin_onboard_shop_on_the_spot(text,uuid,text,text,text,text,text,double precision,double precision,text,text,text,text,text,text);
drop function public.admin_launch_checklist(uuid),public.admin_shop_products(uuid),public.admin_review_products(uuid,jsonb,text),
  public.admin_sign_off_pharmacy(uuid,text),public.admin_withdraw_pharmacy_sign_off(uuid,text);
drop trigger end_private_approvals on public.verticals;
drop trigger clear_shop_marks on public.restaurants;
drop trigger zz_guard_shop_product on public.menu_items;
drop trigger guard_shop_options on public.modifiers;
drop trigger guard_shop_options on public.modifier_options;
drop trigger guard_service_move on public.restaurants;
drop trigger guard_sample_shop on public.restaurants;
drop trigger guard_sample_shop on public.merchant_staff;
-- With the product guard gone, the samples' own stock can go back.
update public.menu_items i set is_available=(was->>'is_available')::boolean,restock_at=(was->>'restock_at')::timestamptz
  from (select distinct on (n.restaurant_id) n.* from private.shop_snapshots n join private.sample_shops s on s.restaurant_id=n.restaurant_id
    where n.reason='before 333' order by n.restaurant_id,n.id desc) snapshot,jsonb_array_elements(snapshot.stock) was
  where i.id=(was->>'id')::uuid and i.restaurant_id=snapshot.restaurant_id
    and (i.is_available,i.restock_at) is distinct from ((was->>'is_available')::boolean,(was->>'restock_at')::timestamptz);
drop function private.guard_service_move(),private.guard_sample_shop(),private.service_checklist(public.restaurants),
  private.assert_service_ready(public.restaurants),private.service_fee_gaps(text),private.service_papers_missing(uuid,text[]),
  private.service_papers(text),private.end_private_approvals(),private.clear_shop_marks(),private.guard_shop_product(),
  private.guard_shop_options(),private.product_version(uuid),private.product_reviewed(uuid),private.needs_product_review(uuid),private.product_categories(text),
  private.snapshot_shops(uuid[],text),private.pharmacy_signed_off(uuid),private.latest_licence(uuid),
  private.shop_product_sellable(public.menu_items),private.required_options_in_stock(uuid),private.service_fee_matches(text,public.zone_type);
notify pgrst,'reload schema';
