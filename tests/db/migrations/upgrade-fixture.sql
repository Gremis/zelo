begin;
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values
('13000000-0000-4000-8000-000000000001','migration-upgrade@example.invalid',now(),'{"full_name":"Synthetic migration manager","is_sindico":true}');
insert into public.condominiums(id,manager_id,name,address) values
('13000000-0000-4000-8000-000000000002','13000000-0000-4000-8000-000000000001','Synthetic migration condominium','Synthetic migration address');
insert into public.occurrences(id,condominium_id,origin,channel,description,status,registered_at,reporter_name,reporter_phone,reporter_unit_or_role,location)
values('13000000-0000-4000-8000-000000000003','13000000-0000-4000-8000-000000000002','public_form','web','Synthetic report preserved during upgrades','new','2026-01-01T12:00:00Z','Synthetic reporter','11900000000','Synthetic unit','Synthetic hall');
insert into public.occurrence_events(occurrence_id,event_type,author_type,author_name,internal_description,is_human_action,visible_to_resident)
values('13000000-0000-4000-8000-000000000003','registered','reporter','Synthetic reporter','Synthetic registration evidence',false,false);
create table private.migration_validation_snapshot(kind text primary key,value jsonb not null);
insert into private.migration_validation_snapshot values
('profile',(select to_jsonb(p) from public.profiles p where id='13000000-0000-4000-8000-000000000001')),
('condominium',(select to_jsonb(c)-'demo_dataset' from public.condominiums c where id='13000000-0000-4000-8000-000000000002')),
('occurrence',(select to_jsonb(o) from public.occurrences o where id='13000000-0000-4000-8000-000000000003')),
('events',(select jsonb_agg(to_jsonb(e) order by id) from public.occurrence_events e where occurrence_id='13000000-0000-4000-8000-000000000003'));
commit;
