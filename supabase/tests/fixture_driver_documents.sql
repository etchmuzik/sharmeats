-- Staging only. Store synthetic metadata inside the caller's local test
-- transaction. No file is uploaded and no review RPC or message is sent.
create function pg_temp.driver_documents(p_profile uuid,p_reviewer uuid)
returns void language plpgsql as $$
declare rider uuid; doc text; file text;
begin
  if not exists(select from public.restaurants where slug='fixture-restaurant'
    and id='e2e00000-0000-4000-8000-000000000010') then
    raise exception 'Expected local staging';
  end if;
  select id into strict rider from public.drivers where profile_id=p_profile;
  foreach doc in array array['national_id','driving_license','vehicle_reg'] loop
    file:=p_profile||'/driver-'||doc||'-1.jpg';
    insert into storage.objects(bucket_id,name) values('kyc',file);
    insert into public.kyc_documents(subject_id,subject_type,doc_type,storage_path,status,reviewed_by,reviewed_at)
      values(rider,'driver',doc,file,'approved',p_reviewer,now());
  end loop;
end $$;
