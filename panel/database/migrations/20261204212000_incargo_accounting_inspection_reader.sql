create table if not exists incargo_admin.inspection_readers (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table incargo_admin.inspection_readers enable row level security;
revoke all on table incargo_admin.inspection_readers from public, anon, authenticated;

create or replace function public.incargo_accounting_inspections(
  p_query text default '', p_date text default '', p_page integer default 0, p_id text default null
) returns jsonb
language plpgsql stable security definer set search_path='' as $body$
declare v_list jsonb; v_detail jsonb; v_last timestamptz; v_stale boolean;
begin
  if not exists(
    select 1 from incargo_admin.inspection_readers a
    join auth.users u on u.id=a.user_id
    where a.user_id=auth.uid() and u.email_confirmed_at is not null
      and lower(u.email)='contabilidad@incargo.co'
      and u.is_anonymous is false and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= now())
  ) then raise exception 'Sin acceso a inspecciones' using errcode='42501'; end if;
  if p_query is null or length(p_query)>100 or p_date is null
     or (p_date<>'' and p_date !~ '^\d{4}-\d{2}-\d{2}$')
     or p_page is null or p_page not between 0 and 10000
     or (p_id is not null and p_id !~ '^[0-9a-f]{64}$') then
    raise exception 'Filtro no válido' using errcode='22023';
  end if;
  select s.last_success,s.last_error is not null or s.last_success is null or s.last_success<now()-interval '10 minutes'
  into v_last,v_stale from incargo_admin.sync_state s where s.kind='inspections';

  if p_id is not null then
    select jsonb_build_object('id',d.hash,'fields',(
         select coalesce(jsonb_object_agg(f, left(z.payload->>f,400)), '{}'::jsonb)
         from unnest(array['fecha','ciudad','empresa','conductor','placa','claseVehiculo',
           'tipoCarroceria','placasemirremolque','modelo','gps','fechaSoat','fechaTecno','tipoTransporte']) f
       ), 'items',case when octet_length(z.payload->>'items') <= 60000 then z.payload->'items' end)
    into v_detail
    from incargo_admin.documents d
    left join incargo_admin.revisions r on r.kind=d.kind and r.hash=d.hash and r.revision=d.current_revision
    cross join lateral (select coalesce(r.payload,d.original_payload) payload) z
    where d.kind='inspections' and d.hash=p_id;
    return jsonb_build_object('record',v_detail,'lastSync',v_last,'stale',coalesce(v_stale,true));
  end if;
  select coalesce(jsonb_agg(e.summary order by e.fecha desc,e.captured_at desc,e.hash desc),'[]'::jsonb)
  into v_list from (
    select d.captured_at,d.hash,coalesce(z.payload->>'fecha','') as fecha,
      jsonb_build_object('id',d.hash,'fecha',left(z.payload->>'fecha',40),'placa',left(z.payload->>'placa',40),
        'conductor',left(z.payload->>'conductor',120),'ciudad',left(z.payload->>'ciudad',120)) summary
    from incargo_admin.documents d
    left join incargo_admin.revisions r on r.kind=d.kind and r.hash=d.hash and r.revision=d.current_revision
    cross join lateral (select coalesce(r.payload,d.original_payload) payload) z
    where d.kind='inspections'
      and (p_date='' or left(z.payload->>'fecha',10)=p_date)
      and (p_query='' or strpos(lower(concat_ws(' ',z.payload->>'placa',z.payload->>'conductor',z.payload->>'ciudad')),lower(p_query))>0)
    order by fecha desc,d.captured_at desc,d.hash desc limit 21 offset (p_page * 20)
  ) e;
  return jsonb_build_object('records',case when jsonb_array_length(v_list)>20 then v_list-20 else v_list end,
    'hasMore',jsonb_array_length(v_list)>20,'lastSync',v_last,'stale',coalesce(v_stale,true));
end
$body$;
revoke all on function public.incargo_accounting_inspections(text,text,integer,text) from public,anon;
grant execute on function public.incargo_accounting_inspections(text,text,integer,text) to authenticated;
