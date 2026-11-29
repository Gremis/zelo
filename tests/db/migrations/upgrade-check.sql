begin;
do $$
begin
  if not coalesce((select to_jsonb(p) @> s.value from public.profiles p cross join private.migration_validation_snapshot s where p.id='13000000-0000-4000-8000-000000000001' and s.kind='profile'),false) then
    raise exception 'Upgrade changed or removed the synthetic profile.';
  end if;
  if not coalesce((select to_jsonb(c) @> s.value from public.condominiums c cross join private.migration_validation_snapshot s where c.id='13000000-0000-4000-8000-000000000002' and s.kind='condominium'),false) then
    raise exception 'Upgrade changed or removed the synthetic condominium.';
  end if;
  if not coalesce((select to_jsonb(o) @> s.value from public.occurrences o cross join private.migration_validation_snapshot s where o.id='13000000-0000-4000-8000-000000000003' and s.kind='occurrence'),false) then
    raise exception 'Upgrade changed or removed the synthetic occurrence.';
  end if;
  if (select jsonb_agg(to_jsonb(e) order by id) from public.occurrence_events e where occurrence_id='13000000-0000-4000-8000-000000000003') is distinct from (select value from private.migration_validation_snapshot where kind='events') then
    raise exception 'Upgrade changed or removed synthetic occurrence history.';
  end if;
end;
$$;
drop table private.migration_validation_snapshot;
commit;
