-- An owner who signs up alone is led to the listing we already prepared.
--
-- The Join page only refused a name that is the same as a listing's. An owner who
-- typed a shorter name ("Tejano's" for "Tejano's Grill House") got a second, empty
-- listing. Now the page asks first: is it one of these? Yes leads to the request to
-- manage it, which still waits for the team. No goes on as before, and such a place
-- still doesn't open by itself, because opening_doubts holds it.
-- Restaurants only: a store can't be asked for that way. Only listings without a login are named, as at the dashboard's own sign-up.
-- Undo: scripts/rollback-346-join-prepared-listing.sql.
set local lock_timeout='3s';

create function private.listings_like(p_name text,p_mobile text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('name',x.name,'area',x.area) order by x.same_phone desc,x.far,x.name),'[]') from (
    select r.name,r.zone as area,n.same_phone,abs(length(n.theirs)-length(n.typed)) as far
    from public.restaurants r cross join lateral (select private.plain_name(p_name) as typed,private.plain_name(r.name) as theirs,
      coalesce(private.partner_mobile(r.phone)=p_mobile,false) as same_phone) n
    where r.vertical_id='food' and r.merchant_type='third_party'
      and (n.same_phone or length(n.typed)>=4 and length(n.theirs)>=4 and (position(n.typed in n.theirs)>0 or position(n.theirs in n.typed)>0))
      and not exists(select from public.merchant_staff m where m.restaurant_id=r.id)
      and not exists(select from private.sample_shops s where s.restaurant_id=r.id)
      and not exists(select from private.purchase_branches b where b.restaurant_id=r.id)
      and not private.is_removed('restaurant',r.id)
    order by n.same_phone desc,far,r.name limit 3) x
$$;
revoke all on function private.listings_like(text,text) from public,anon,authenticated,service_role;

do $patch$
declare def text:=pg_get_functiondef('public.partner_join_begin(uuid,text,jsonb)'::regprocedure); step text[];
begin
  foreach step slice 1 in array array[[$a$known private.partner_joins; address text;$a$,$b$known private.partner_joins; address text; near jsonb;$b$],[$a$    clean:=jsonb_build_object('name',person,'shop',shop,$a$,$b$    -- 346: perhaps a listing we already prepared. The person says so, or says it isn't.
    if p_kind='restaurant' and p_details->'different' is distinct from 'true'::jsonb then
      near:=private.listings_like(shop,mobile);
      if near<>'[]'::jsonb then raise exception 'MAYBE_LISTED' using errcode='23514',detail=near::text; end if;
    end if;
    clean:=jsonb_build_object('name',person,'shop',shop,$b$]] loop
    if length(def)-length(replace(def,step[1],''))<>length(step[1]) then raise exception 'Unexpected body'; end if;
    def:=replace(def,step[1],step[2]);
  end loop;
  execute def;
end $patch$;
notify pgrst,'reload schema';
