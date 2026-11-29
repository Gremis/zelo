begin;

lock table public.condominiums, public.occurrences, public.occurrence_events, public.occurrence_attachments, public.funcionarios, private.occurrence_upload_sessions in share row exclusive mode;

drop function public.prepare_account_demo(uuid,jsonb);
drop function public.register_account_demo(uuid,text,jsonb);
drop function private.lock_account_demo(uuid);

create temporary table retired_fixture_occurrences(id uuid primary key, registration jsonb) on commit drop;
insert into retired_fixture_occurrences select occurrence_id,registration from private.account_demo_occurrences;
create temporary table retired_fixture_condominiums(id uuid primary key) on commit drop;
insert into retired_fixture_condominiums select condominium_id from private.account_demo_condominiums
union select id from public.condominiums where demo_dataset is not null;

do $$
begin
  if to_regclass('local_demo.occurrences') is not null then
    execute 'insert into retired_fixture_occurrences select occurrence_id,input from local_demo.occurrences where occurrence_id is not null on conflict do nothing';
  end if;
  if to_regclass('local_demo.condominiums') is not null then
    execute 'insert into retired_fixture_condominiums select condominium_id from local_demo.condominiums on conflict do nothing';
  end if;
end;
$$;

delete from retired_fixture_occurrences f using public.occurrences o
where o.id=f.id and (
  o.description is distinct from f.registration->>'description'
  or o.reporter_name is distinct from f.registration->>'reporterName'
  or o.reporter_phone is distinct from f.registration->>'reporterPhone'
  or o.reporter_unit_or_role is distinct from f.registration->>'reporterUnitOrRole'
  or o.location is distinct from f.registration->>'location'
  or o.status<>'new' or o.final_priority is not null or o.responsible_name is not null
  or exists(select 1 from public.occurrence_events e where e.occurrence_id=o.id and e.event_type<>'registered')
  or exists(select 1 from public.occurrence_attachments a where a.occurrence_id=o.id)
  or exists(select 1 from private.occurrence_commands c where c.occurrence_id=o.id)
  or exists(select 1 from private.occurrence_upload_sessions u where u.occurrence_id=o.id)
);

drop table private.account_demo_occurrences;
drop table private.account_demo_condominiums;
drop table private.account_demo;

drop trigger if exists ori76_capture_registration on public.occurrence_events;
do $$
declare entry record;
begin
  for entry in select t.tgname from pg_trigger t join pg_proc p on p.oid=t.tgfoid join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='local_demo' and t.tgrelid='public.occurrence_events'::regclass loop
    execute format('drop trigger %I on public.occurrence_events',entry.tgname);
  end loop;
  if exists(select 1 from pg_namespace where nspname='local_demo') then
    execute 'drop schema local_demo cascade';
  end if;
end;
$$;

delete from private.public_registration_attempts where occurrence_id in (select id from retired_fixture_occurrences);
delete from public.occurrence_completions where occurrence_id in (select id from retired_fixture_occurrences);
delete from public.occurrence_events where occurrence_id in (select id from retired_fixture_occurrences);
delete from public.occurrences where id in (select id from retired_fixture_occurrences);

delete from public.condominiums c where c.id in (select id from retired_fixture_condominiums)
  and not exists(select 1 from public.occurrences o where o.condominium_id=c.id)
  and not exists(select 1 from public.funcionarios f where f.condominio_id=c.id)
  and not exists(select 1 from private.occurrence_upload_sessions u where u.condominium_id=c.id);
alter table public.condominiums drop column demo_dataset;
notify pgrst,'reload schema';
commit;
