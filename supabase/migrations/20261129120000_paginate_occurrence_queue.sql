begin;

drop function public.portfolio_occurrence_queue();
create function public.portfolio_occurrence_queue(target_status text default null, after_cursor jsonb default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb; column_data jsonb := '{}'::jsonb; selected_status text; page_items jsonb; total bigint; next_cursor jsonb;
begin
  if auth.role() is distinct from 'authenticated' or not public.has_active_session() then
    raise exception using errcode='28000', message='Active confirmed session required.';
  end if;
  if not exists(select 1 from public.profiles where id=auth.uid() and is_sindico) then
    raise exception using errcode='42501', message='Manager profile required.';
  end if;
  if target_status is not null and target_status not in ('new','in_progress','delegated','completed') then
    raise exception using errcode='22023', message='Invalid queue status.';
  end if;
  if after_cursor is not null and (target_status is null or jsonb_typeof(after_cursor) <> 'object'
    or not (after_cursor ?& array['rank','time','number','id'])
    or (after_cursor->>'rank')::integer not between 0 and 3
    or (after_cursor->>'time')::numeric is null or (after_cursor->>'number')::bigint is null or (after_cursor->>'id')::uuid is null) then
    raise exception using errcode='22023', message='Invalid queue cursor.';
  end if;
  foreach selected_status in array array['new','in_progress','delegated','completed'] loop
    select count(*) into total from public.occurrences o join public.condominiums c on c.id=o.condominium_id
    where c.manager_id=auth.uid() and o.status=selected_status;
    page_items := '[]'::jsonb; next_cursor := null;
    if target_status is null or target_status=selected_status then
      with candidates as (
        select o.id, o.number,
          case when o.status='completed' then 0 else case coalesce(o.final_priority,o.suggested_priority) when 'urgent' then 0 when 'normal' then 1 when 'low' then 2 else 3 end end as rank,
          case when o.status='completed' then -extract(epoch from o.completed_at) else extract(epoch from o.registered_at) end as sort_time
        from public.occurrences o join public.condominiums c on c.id=o.condominium_id
        where c.manager_id=auth.uid() and o.status=selected_status
      ), page as materialized (
        select * from candidates where after_cursor is null or
          (rank,sort_time,number,id) > ((after_cursor->>'rank')::integer,(after_cursor->>'time')::numeric,(after_cursor->>'number')::bigint,(after_cursor->>'id')::uuid)
        order by rank,sort_time,number,id limit 21
      ), shown as (select * from page order by rank,sort_time,number,id limit 20)
      select coalesce(jsonb_agg(        jsonb_build_object(
          'id', o.id, 'number', o.number, 'status', o.status,
          'condominium', jsonb_build_object('id', c.id, 'name', c.name),
          'reporterUnitOrRole', o.reporter_unit_or_role,
          'description', left(o.description, 240) || case when length(o.description)>240 then '…' else '' end, 'location', null,
          'suggestedPriority', o.suggested_priority, 'finalPriority', o.final_priority,
          'effectivePriority', coalesce(o.final_priority, o.suggested_priority),
          'suggestionReason', left(o.suggestion_reason, 240), 'suggestionSource', o.suggestion_source,
          'suggestionPending', o.suggested_priority is not null and o.final_priority is null and o.priority_decided_at is null,
          'reporterName', o.reporter_name, 'registeredAt', o.registered_at, 'completedAt', o.completed_at, 'responsibleName', o.responsible_name, 'dueDate', o.due_date
        ) order by p.rank,p.sort_time,p.number,p.id), '[]'::jsonb),
        case when (select count(*) from page)>20 then
          (select jsonb_build_object('rank',rank,'time',sort_time,'number',number,'id',id) from shown order by rank desc,sort_time desc,number desc,id desc limit 1)
        end
      into page_items,next_cursor from shown p join public.occurrences o on o.id=p.id join public.condominiums c on c.id=o.condominium_id;
    end if;
    column_data := column_data || jsonb_build_object(selected_status,jsonb_build_object('count',total,'items',page_items,'nextCursor',case when next_cursor is null then null else next_cursor::text end));
  end loop;
  select jsonb_build_object('columns',column_data,'openByPriority',jsonb_build_object(
    'urgent',count(*) filter(where coalesce(o.final_priority,o.suggested_priority)='urgent'),
    'normal',count(*) filter(where coalesce(o.final_priority,o.suggested_priority)='normal'),
    'low',count(*) filter(where coalesce(o.final_priority,o.suggested_priority)='low'),
    'unclassified',count(*) filter(where coalesce(o.final_priority,o.suggested_priority) is null)
  )) into result from public.occurrences o join public.condominiums c on c.id=o.condominium_id
    where c.manager_id=auth.uid() and o.status<>'completed';
  return result;
end;
$$;
revoke all on function public.portfolio_occurrence_queue(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.portfolio_occurrence_queue(text,jsonb) to authenticated;
create index occurrences_open_page_idx on public.occurrences(condominium_id,status,
  (case coalesce(final_priority,suggested_priority) when 'urgent' then 0 when 'normal' then 1 when 'low' then 2 else 3 end),registered_at,number,id) where status<>'completed';
create index occurrences_completed_page_idx on public.occurrences(condominium_id,completed_at desc,number,id) where status='completed';
notify pgrst,'reload schema';
commit;
