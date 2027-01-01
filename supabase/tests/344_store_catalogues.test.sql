\set ON_ERROR_STOP on
begin;
set local plpgsql.check_asserts=on;
do $$ begin
  if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema private;
\ir ../migrations/344_store_catalogues.sql
do $$ declare who text; rel text;
begin
  foreach who in array array['anon','authenticated','service_role'] loop
    foreach rel in array array['private.store_catalogues','private.store_catalogue_products'] loop
      assert (select relrowsecurity from pg_class where oid=rel::regclass);
      assert not has_table_privilege(who,rel,'select,insert,update,delete,truncate,references,trigger');
    end loop;
    assert not has_function_privilege(who,'private.check_store_publication()','execute');
    assert has_function_privilege(who,'public.list_store_catalogues()','execute')=(who<>'service_role');
    assert has_function_privilege(who,'public.store_catalogue_products(text,uuid,int)','execute')=(who<>'service_role');
  end loop;
  assert not exists(select from public.list_store_catalogues());
end $$;
insert into private.store_catalogues(store) values ('market'),('groceries'),('pharmacy');
insert into private.store_catalogue_products
select 'market','SE-MA-'||lpad(n::text,14,'0'),n,'Water','مياه','Water','1 L',20,null,'One litre','لتر'
from generate_series(0,259) n order by n desc;
insert into private.store_catalogue_products values
 ('pharmacy','SE-PH-00000000000001',1,'Hair care','شعر','Shampoo','1 pc',30,null,'Hair wash','شامبو');
do $$ declare variant text;
begin
  foreach variant in array array['wrong section','wrong store','foreign URL','bad price'] loop
    begin
      insert into private.store_catalogue_products values
        ('pharmacy',case when variant='wrong store' then 'SE-GR-00000000000002' else 'SE-PH-00000000000002' end,
         2,case when variant='wrong section' then 'Medicines' else 'Oral care' end,'عناية','Brush','1 pc',
         case when variant='bad price' then 0 else 20 end,
         case when variant='foreign URL' then 'https://example.invalid/p.png' end,'Brush','فرشاة');
      raise exception 'invalid publication accepted for %',variant;
    exception when check_violation then null; end;
  end loop;
end $$;
update private.store_catalogues set published_at=now() where store in ('market','groceries');
update private.store_catalogues set published_at=now()+interval '1 day' where store='pharmacy';
select set_config('test.edition',edition::text,true) from private.store_catalogues where store='market';
select set_config('test.health',edition::text,true) from private.store_catalogues where store='pharmacy';
set local role anon;
do $$ declare ed uuid:=current_setting('test.edition')::uuid;
begin
  assert (select count(*)=1 and max(product_count)=260 from public.list_store_catalogues());
  assert (select count(*)=250 and min("position")=0 and max("position")=249 from public.store_catalogue_products('market',ed));
  assert (select count(*)=10 and min("position")=250 from public.store_catalogue_products('market',ed,249));
  assert not exists(select from public.store_catalogue_products('pharmacy',ed));
  assert not exists(select from public.store_catalogue_products('pharmacy',current_setting('test.health')::uuid));
  assert not exists(select from public.store_catalogue_products('market',ed,-2));
  assert not exists(select from public.store_catalogue_products('fake',ed));
end $$;
reset role;
do $$ begin
  begin
    update private.store_catalogue_products set price_egp=100 where store='market';
    raise exception 'Published prices are frozen';
  exception when check_violation then null; end;
  begin
    delete from private.store_catalogue_products where store='market';
    raise exception 'Published items are frozen';
  exception when check_violation then null; end;
end $$;
update private.store_catalogues set published_at=null;
update private.store_catalogue_products set price_egp=100 where store='market';
update private.store_catalogues set published_at=now();
set local role authenticated;
do $$ begin
  assert (select count(*)=2 from public.list_store_catalogues());
  assert not exists(select from public.store_catalogue_products('market',current_setting('test.edition')::uuid));
  assert (select description_ar='شامبو' from public.store_catalogue_products('pharmacy',
    (select edition from public.list_store_catalogues() where store='pharmacy')));
end $$;
reset role;
update private.store_catalogues set published_at=null;
delete from private.store_catalogues;
\ir ../../scripts/rollback-344-store-catalogues.sql
do $$ begin
  assert to_regclass('private.store_catalogues') is null;
  assert to_regprocedure('public.list_store_catalogues()') is null;
end $$;
rollback;
