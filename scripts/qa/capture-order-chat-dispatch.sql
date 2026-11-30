\set ON_ERROR_STOP on
begin;
-- pg_net sends only after commit. Capture and remove our two HTTP requests
-- inside this transaction so the actual edge handler can receive each twice.
create temporary table original_push_endpoint as select value from public.platform_settings where key='functions_base_url';
do $$ begin
  assert not exists(select from original_push_endpoint where coalesce(value #>> '{}','') <> '');
end $$;
insert into public.platform_settings(key,value) values('functions_base_url','"http://127.0.0.1:54321/qa-chat"')
  on conflict(key) do update set value=excluded.value;
create temporary table chat_receipts as select id from public.push_messages
  where event='new_message' and order_id=:'order_id' and status='queued'
    and idempotency_key in ('order-message:'||:'first_id','order-message:'||:'second_id');
update public.push_messages set queued_at='-infinity' where id in(select id from chat_receipts);
do $$ begin
  assert (select count(*)=2 from chat_receipts);
  assert public.dispatch_push_outbox(2)=2;
end $$;
with captured as (
  delete from net.http_request_queue where url='http://127.0.0.1:54321/qa-chat/expo-push'
  returning convert_from(body,'UTF8')::jsonb as envelope
)
select jsonb_agg(envelope) from captured;
update public.push_messages set queued_at=now() where id in(select id from chat_receipts);
update public.platform_settings set value=(select value from original_push_endpoint)
  where key='functions_base_url' and exists(select from original_push_endpoint);
delete from public.platform_settings where key='functions_base_url' and not exists(select from original_push_endpoint);
commit;
