-- An unavailable item holds dispatch until the customer approves. The offer
-- allocator can resume immediately; these clocks concern delay alerts only.
create function private.dispatch_recovery_since(o public.orders)
returns timestamptz language sql stable set search_path='' as $$
  select case when o.item_recovery_id is null then greatest(o.placed_at,
    public.dispatch_offer_at(o.scheduled_for,o.sla_minutes),
    (select max(p.decided_at) from private.order_item_recoveries p where p.order_id=o.id and p.status='approved'))
  end
$$;
revoke all on function private.dispatch_recovery_since(public.orders) from public,anon,authenticated;

create or replace function private.dispatch_stuck_rows()
returns table(shape text,order_id uuid,status text,age_minutes numeric,detail text)
language sql stable security definer set search_path='' as $$
  with active as materialized (
    select o.id,o.status,o.assigned_driver_id,private.dispatch_recovery_since(o) as since
    from public.orders o where o.status in ('placed','accepted','preparing','ready') and o.item_recovery_id is null
  )
  select 'undispatched',o.id,o.status::text,round(extract(epoch from(now()-o.since))/60,1),'live order with no driver assigned'
    from active o where o.status<>'placed' and o.assigned_driver_id is null and o.since<now()-interval '10 minutes'
  union all
  select 'offer_churn',o.id,o.status::text,round(extract(epoch from(now()-o.since))/60,1),
    're-offered '||count(*)::text||' times, never accepted'
    from active o join public.order_assignments a on a.order_id=o.id and a.assigned_at>=o.since
    where o.status<>'placed' and o.since<now()-interval '10 minutes'
      and not exists(select from public.order_assignments acc where acc.order_id=o.id and acc.status='accepted')
    group by o.id,o.status,o.since having count(*)>=3
  union all
  select 'stale_offer',o.id,o.status::text,round(extract(epoch from(now()-greatest(a.assigned_at,o.since)))/60,1),
    'offer outstanding with no response'
    from active o join public.order_assignments a on a.order_id=o.id and a.status='offered'
    where greatest(a.assigned_at,o.since)<now()-interval '15 minutes'
$$;

do $migration$
declare changes record; def text;
begin
  for changes in select * from (values
    ('private.sync_order_ops_exceptions()', 'greatest(o.placed_at,public.dispatch_offer_at(o.scheduled_for,o.sla_minutes))+interval ''10 minutes''',
      'private.dispatch_recovery_since(o)+interval ''10 minutes'''),
    ('private.sync_order_ops_exceptions()', '(o.scheduled_for is null or public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)<=statement_timestamp()) and not exists',
      'private.dispatch_recovery_since(o)<=statement_timestamp()-interval ''10 minutes'' and not exists'),
    ('private.order_ops_recovered(uuid,text[])', 'coalesce(public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)>statement_timestamp(),false)',
      'coalesce(private.dispatch_recovery_since(o)>statement_timestamp()-interval ''10 minutes'',true)'),
    ('public.get_my_order_recovery(uuid)', '(o.scheduled_for is null or public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)<=statement_timestamp()) and not exists',
      'private.dispatch_recovery_since(o)<=statement_timestamp()-interval ''10 minutes'' and not exists'),
    ('public.dispatch_watchdog()', 'greatest(o.placed_at,public.dispatch_offer_at(o.scheduled_for,o.sla_minutes)) < now()',
      'private.dispatch_recovery_since(o) < now()')
  ) anchors(signature,before,after) loop
    def:=pg_get_functiondef(changes.signature::regprocedure);
    if (length(def)-length(replace(def,changes.before,'')))/length(changes.before)<>1 then
      raise exception 'Unknown dispatch recovery authority: %',changes.signature;
    end if;
    execute replace(def,changes.before,changes.after);
  end loop;
end $migration$;

-- An old incident can outlive a brief hold between sweeps. Retire its
-- pre-hold dispatch reasons, retaining any unrelated reasons, owner and due time.
create function private.clear_held_dispatch_symptoms() returns trigger
language plpgsql security definer set search_path='' as $$
declare episode private.order_ops_exceptions; remaining text[];
begin
  select e.* into episode from private.order_ops_exceptions e where e.order_id=new.id and e.resolved_at is null
    and e.reasons && array['undispatched','offer_churn','stale_offer'] for update;
  if not found then return new; end if;
  remaining:=array(select reason from unnest(episode.reasons) reason where reason not in ('undispatched','offer_churn','stale_offer'));
  if cardinality(remaining)>0 then
    update private.order_ops_exceptions set reasons=remaining where order_id=new.id;
  elsif private.order_ops_recovered(new.id,remaining) then
    update private.order_ops_exceptions set resolved_at=clock_timestamp() where order_id=new.id;
  end if;
  return new;
end $$;
revoke all on function private.clear_held_dispatch_symptoms() from public,anon,authenticated;
create trigger clear_held_dispatch_symptoms after update of item_recovery_id on public.orders
for each row when (new.item_recovery_id is distinct from old.item_recovery_id and new.status in ('accepted','preparing','ready'))
execute function private.clear_held_dispatch_symptoms();
notify pgrst,'reload schema';
