begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(7);
select ok(to_regclass('private.account_demo') is null,'Account demonstration control is removed');
select ok(to_regclass('private.account_demo_condominiums') is null,'Demonstration condominium mapping is removed');
select ok(to_regclass('private.account_demo_occurrences') is null,'Demonstration occurrence mapping is removed');
select ok(to_regprocedure('public.prepare_account_demo(uuid,jsonb)') is null,'Demonstration preparation is removed');
select ok(to_regprocedure('public.register_account_demo(uuid,text,jsonb)') is null,'Demonstration registration is removed');
select ok(to_regnamespace('local_demo') is null,'Local demonstration schema is removed');
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
values('12700000-0000-4000-8000-000000000001','retired-demo@example.invalid',now(),'{"is_sindico":true}');
select is((select count(*) from public.condominiums where manager_id='12700000-0000-4000-8000-000000000001'),0::bigint,'New managers have no synthetic condominiums');
select * from finish();
rollback;
