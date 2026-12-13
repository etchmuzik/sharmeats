\ir 266_driver_offer_fixture.sql
set plpgsql.check_asserts=on;
\ir ../migrations/241_repeatable_order_notifications.sql
alter table push_messages add column category text default 'operational',add column retain_until timestamptz default now()+interval '30 days',
  add column custom_title text,add column custom_body text;
alter table orders add column handoff_issue_id uuid,add column item_recovery_id uuid;
create table private.order_item_recoveries(id uuid primary key,order_id uuid,status text,expires_at timestamptz);
create table private.order_handoff_issues(id uuid primary key,order_id uuid,kind text,reported_by uuid,deadline_at timestamptz,
 response text,escalated_at timestamptz,resolved_at timestamptz,driver_id uuid);
create function private.handoff_current(i private.order_handoff_issues,o public.orders) returns boolean language sql stable
 as $$select o.assigned_driver_id=i.driver_id and o.status not in ('delivered','cancelled')$$;
\ir ../migrations/280_action_notifications.sql
