begin;

-- Internal union: existing authenticated reader keeps precisely its own
-- record authorization and projection. No evidence added for accounting.
create view incargo_admin.inspection_reader_payloads with (security_invoker = true) as
select d.hash, d.captured_at, coalesce(r.payload,d.original_payload) as payload, 'legacy'::text as source
from incargo_admin.documents d left join incargo_admin.revisions r
  on r.kind=d.kind and r.hash=d.hash and r.revision=d.current_revision
where d.kind='inspections'
union all
select id, received_at, payload - 'firma' - 'fotos', 'native'::text from incargo_admin.native_inspections;
revoke all on incargo_admin.inspection_reader_payloads from public,anon,authenticated,service_role;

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
    select jsonb_build_object('id',d.hash,'source',d.source,'fields',(
         select coalesce(jsonb_object_agg(f, left(z.payload->>f,400)), '{}'::jsonb)
         from unnest(array['fecha','ciudad','empresa','conductor','placa','claseVehiculo',
           'tipoCarroceria','placasemirremolque','modelo','gps','fechaSoat','fechaTecno','tipoTransporte']) f
       ), 'items',case when octet_length(z.payload->>'items') <= 60000 then z.payload->'items' end)
    into v_detail
    from incargo_admin.inspection_reader_payloads d
    cross join lateral (select d.payload) z
    where true and d.hash=p_id;
    return jsonb_build_object('record',v_detail,'lastSync',v_last,'stale',coalesce(v_stale,true));
  end if;
  select coalesce(jsonb_agg(e.summary order by e.fecha desc,e.captured_at desc,e.hash desc),'[]'::jsonb)
  into v_list from (
    select d.captured_at,d.hash,left(coalesce(z.payload->>'fecha',''),10) as fecha,
      jsonb_build_object('id',d.hash,'source',d.source,'fecha',left(z.payload->>'fecha',40),'placa',left(z.payload->>'placa',40),
        'conductor',left(z.payload->>'conductor',120),'ciudad',left(z.payload->>'ciudad',120)) summary
    from incargo_admin.inspection_reader_payloads d
    cross join lateral (select d.payload) z
    where true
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
commit;
