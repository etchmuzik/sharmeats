-- Service hours describe work at the restaurant. A scheduled delivery is an
-- arrival at the buyer's saved address, possibly after the restaurant closes.
create function private.kitchen_interval_open(hours jsonb,work_start timestamptz,pickup timestamptz) returns boolean
language plpgsql stable parallel safe set search_path='' as $$
declare from_day date; to_day date;
begin
 if hours is null then return true;end if;
 if not private.weekly_service_open(hours,work_start) then return false;end if;
 if pickup<=work_start then return true;end if;
 if (select sum((end_min-start_min+1440)%1440+case when end_min-start_min=1440 then 1440 else 0 end)=10080
     from private.service_windows(hours)) then return true;end if;
 -- Two complete weeks necessarily contain a real closed interval even when
 -- one local gap was entirely skipped by Cairo's spring clock change.
 if pickup-work_start>=interval '15 days' then return false;end if;
 from_day:=(work_start at time zone 'Africa/Cairo')::date-1;
 to_day:=(pickup at time zone 'Africa/Cairo')::date;
 -- Closing boundaries and the midnight clock transitions are the only points
 -- where an open interval can become closed. Inspect both occurrences near DST.
 return not exists(
   with days as (select from_day+d as day from generate_series(0,to_day-from_day) d),
   walls as (select day::timestamp as wall from days union all
     select d.day::timestamp+make_interval(mins=>w.end_min+case when w.end_min<w.start_min then 1440 else 0 end)
     from days d join private.service_windows(hours) w on w.weekday=extract(dow from d.day)::int),
   boundaries as (select (wall at time zone 'Africa/Cairo')+make_interval(hours=>delta) as instant
     from walls cross join generate_series(-1,1) delta)
   select from boundaries where instant>work_start and instant<pickup and not private.weekly_service_open(hours,instant)
 );
end $$;

create function private.checkout_delivery_slots(p_restaurant_id uuid,p_address_id uuid,p_times timestamptz[])
returns table(delivery_at timestamptz,available boolean,reason text,prep_start_at timestamptz,pickup_at timestamptz,prep_minutes integer,sla_minutes integer)
language plpgsql stable security definer set search_path='' as $$
declare buyer uuid:=auth.uid(); venue public.restaurants; addr public.addresses; settings private.restaurant_service_settings; feasibility record;
 checked_at timestamptz:=statement_timestamp(); enabled boolean; dispatch_min int; transit_min int; base_prep int; current_prep int; arrival timestamptz;
begin
 if buyer is null then raise exception 'AUTH_REQUIRED' using errcode='42501';end if;
 if p_times is null or cardinality(p_times)>16 or coalesce(array_ndims(p_times),1)>1 or exists(select from unnest(p_times) t where t is null or not isfinite(t)) then
   raise exception 'INVALID_AVAILABILITY_QUERY' using errcode='23514';end if;
 select a.* into addr from public.addresses a where a.id=p_address_id and a.user_id=buyer;
 if not found then raise exception 'ADDRESS_NOT_FOUND' using errcode='23514';end if;
 select r.* into venue from public.restaurants r where r.id=p_restaurant_id and r.is_active and public.user_can_view_vertical(buyer,r.vertical_id);
 if not found then raise exception 'MERCHANT_NOT_FOUND' using errcode='23514';end if;
 select s.* into settings from private.restaurant_service_settings s where s.restaurant_id=venue.id;
 select f.* into feasibility from public.delivery_feasibility(venue.id,addr.geo) f;
 select coalesce((select s.value='true'::jsonb from public.platform_settings s where s.key='scheduled_orders_enabled'),false),
   greatest(0,coalesce((select (s.value#>>'{}')::int from public.platform_settings s where s.key='dispatch_buffer_minutes'),5))
 into enabled,dispatch_min;
 base_prep:=greatest(0,coalesce(venue.prep_time_high,30));
 current_prep:=greatest(0,private.checkout_prep_minutes(venue.prep_time_high,venue.busy_until,venue.busy_extra_minutes,now()));
 transit_min:=feasibility.eta_minutes-current_prep-dispatch_min;
 foreach arrival in array p_times loop
   delivery_at:=arrival;prep_start_at:=null;pickup_at:=null;sla_minutes:=null;prep_minutes:=null;
   if not enabled then reason:='scheduling_disabled';
   elsif not venue.is_open then reason:='manual_closed';
   elsif feasibility.in_range is false then reason:='out_of_range';
   elsif feasibility.in_range is null or feasibility.distance_m is null or transit_min is null or transit_min<0 then reason:='route_unverified';
   else
     pickup_at:=arrival-make_interval(mins=>transit_min);
     prep_minutes:=greatest(0,private.checkout_prep_minutes(venue.prep_time_high,venue.busy_until,venue.busy_extra_minutes,
        pickup_at-make_interval(mins=>dispatch_min+base_prep)));
     sla_minutes:=transit_min+dispatch_min+prep_minutes;
     prep_start_at:=public.dispatch_offer_at(arrival,sla_minutes);
     reason:=case when prep_start_at<checked_at or arrival<=checked_at then 'too_soon'
       when prep_start_at<settings.paused_until then 'paused'
       when not private.kitchen_interval_open(settings.weekly_hours,prep_start_at,pickup_at) then 'outside_hours' else 'open' end;
   end if;
   available:=reason='open';return next;
 end loop;
end $$;
revoke all on function private.kitchen_interval_open(jsonb,timestamptz,timestamptz),private.checkout_delivery_slots(uuid,uuid,timestamptz[]) from public,anon,authenticated;
create function public.get_checkout_delivery_slots(p_restaurant_id uuid,p_address_id uuid,p_times timestamptz[])
returns table(delivery_at timestamptz,available boolean,reason text,prep_start_at timestamptz,pickup_at timestamptz)
language sql stable security definer set search_path='' as $$
 select s.delivery_at,s.available,s.reason,s.prep_start_at,s.pickup_at from private.checkout_delivery_slots(p_restaurant_id,p_address_id,p_times) s
$$;
revoke all on function public.get_checkout_delivery_slots(uuid,uuid,timestamptz[]) from public,anon;
grant execute on function public.get_checkout_delivery_slots(uuid,uuid,timestamptz[]) to authenticated;

do $migration$
declare def text:=pg_get_functiondef('private.place_order(uuid,uuid,jsonb,text,integer,text,text,timestamptz,text,uuid,public.dropoff_preference,text,public.allergy_key_type[])'::regprocedure);
 marker text:='select f.in_range, f.eta_minutes into v_in_range, v_eta_minutes from public.delivery_feasibility(p_restaurant_id, v_addr.geo) f;';
 address_read text:='select * into v_addr from public.addresses where addresses.id = p_address_id and addresses.user_id = v_user';
 calendar text:='and (s.weekly_hours is not null or s.paused_until>clock_timestamp())';
 capture text:=pg_get_functiondef('private.capture_kitchen_plan()'::regprocedure);
begin
 if strpos(def,marker)=0 or strpos(def,address_read||';')=0 or strpos(def,calendar)=0 or strpos(def,'v_eta_minutes int;')=0 or strpos(capture,'r.busy_extra_minutes,now()')=0 then
    raise exception 'Unknown scheduled checkout authority';end if;
 def:=replace(def,'v_eta_minutes int;','v_eta_minutes int; scheduled_plan record;');
 def:=replace(def,calendar,'and p_scheduled_for is null '||calendar);
 -- Keep the verified address coordinates and the order address snapshot
 -- together when a saved pin is edited during scheduled checkout.
 def:=replace(def,address_read||';','if p_scheduled_for is null then '||address_read||'; else '||address_read||' for share; end if;');
 execute replace(def,marker,'if p_scheduled_for is null then '||marker||$guard$
  else
    select s.* into strict scheduled_plan from private.checkout_delivery_slots(p_restaurant_id,p_address_id,array[p_scheduled_for]) s;
    if not scheduled_plan.available then
      raise exception using errcode='23514',message=case scheduled_plan.reason
        when 'too_soon' then 'SCHEDULED_TOO_SOON' when 'route_unverified' then 'SCHEDULED_ROUTE_UNVERIFIED'
        when 'scheduling_disabled' then 'SCHEDULED_ORDERS_DISABLED' when 'out_of_range' then 'OUT_OF_RANGE'
        when 'manual_closed' then 'MERCHANT_CLOSED' else 'SCHEDULED_SLOT_UNAVAILABLE' end;
    end if;
    v_in_range:=true;v_eta_minutes:=scheduled_plan.sla_minutes;
  end if;$guard$);
 execute replace(capture,'r.busy_extra_minutes,now()',
  'r.busy_extra_minutes,greatest(now(),public.dispatch_offer_at(new.scheduled_for,new.sla_minutes))');
end $migration$;
notify pgrst,'reload schema';
