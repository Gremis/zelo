begin;

do $$
begin
  if to_regclass('private.account_demo_condominiums') is null then
    return;
  end if;
  lock table public.condominiums in share row exclusive mode;
  create temporary table adapted_fixture_condominiums(id uuid primary key) on commit drop;
  insert into adapted_fixture_condominiums
  select c.id from public.condominiums c
  where (c.demo_dataset is not null or exists(
    select 1 from private.account_demo_condominiums f where f.condominium_id=c.id
  )) and not (
    (c.name='Condomínio Sintético Demo A' and c.address='Rua Fictícia da Demo, 100 — endereço sintético')
    or (c.name='Condomínio Sintético Demo B' and c.address='Rua Fictícia da Demo, 200 — endereço sintético')
  );
  if to_regclass('local_demo.condominiums') is not null then
    execute 'insert into adapted_fixture_condominiums select c.id from public.condominiums c join local_demo.condominiums f on f.condominium_id=c.id where not ((c.name=''Condomínio Sintético Demo A'' and c.address=''Rua Fictícia da Demo, 100 — endereço sintético'') or (c.name=''Condomínio Sintético Demo B'' and c.address=''Rua Fictícia da Demo, 200 — endereço sintético'')) on conflict do nothing';
    execute 'delete from local_demo.condominiums where condominium_id in (select id from adapted_fixture_condominiums)';
  end if;
  delete from private.account_demo_condominiums where condominium_id in (select id from adapted_fixture_condominiums);
  update public.condominiums set demo_dataset=null where id in (select id from adapted_fixture_condominiums);
end;
$$;

commit;
