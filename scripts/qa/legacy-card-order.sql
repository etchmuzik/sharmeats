-- Disposable loopback fixture for a card checkout that predates the COD launch
-- gate. The table lock spans disabling and restoring the gate in one transaction.
\set ON_ERROR_STOP on
begin;
select exists(select from public.orders o join public.restaurants r on r.id=o.restaurant_id
 where o.id=:'order_id' and o.user_id=:'buyer' and r.slug='qa-order-handoff'
 and o.payment_method='cash_on_delivery' and o.payment_status='pending' and o.status='placed')
 and not exists(select from public.platform_settings where key='functions_base_url' and nullif(value #>> '{}','') is not null)
 and exists(select from pg_trigger where tgrelid='public.orders'::regclass and tgname='orders_reject_non_cod_payment_trg' and tgenabled='O')
 as local_fixture \gset
\if :local_fixture
\else
 \echo 'Expected the synthetic order, active checkout guard and push-disabled local staging'
 \quit 1
\endif
alter table public.orders disable trigger orders_reject_non_cod_payment_trg;
update public.orders set payment_method='card' where id=:'order_id';
alter table public.orders enable trigger orders_reject_non_cod_payment_trg;
insert into public.payment_attempts(order_id,user_id,status,amount_egp,integration_id,provider_order_id)
 select id,user_id,'ready',total_egp,'fixture-integration',:'provider_order' from public.orders where id=:'order_id';
update public.users set role='admin' where id=:'refund_admin';
commit;
