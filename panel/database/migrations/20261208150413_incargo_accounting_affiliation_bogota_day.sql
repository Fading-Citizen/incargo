begin;
-- Fail closed on changed SQL (including other proposals), a shadowing helper, or an unexpected definer.
do $guard$ declare existing pg_proc; begin
  select * into strict existing from pg_catalog.pg_proc where oid='public.incargo_accounting_affiliations(text,text,integer,text)'::regprocedure;
  if md5(existing.prosrc)<>'99d61f5e02316db58add947ddaafa4a8' or not existing.prosecdef or existing.proowner<>(select oid from pg_catalog.pg_roles where rolname=current_user) then
    raise exception 'Unexpected affiliation reader definition or owner; reconcile this migration before applying';
  end if;
  if to_regprocedure('incargo_admin.accounting_bogota_day(text)') is not null then raise exception 'Date helper already present; inspect existing revision'; end if;
end $guard$;
-- Only an explicit ISO date, or an ISO instant with explicit offset, has an attributable calendar day.
-- Drop fractions only after grammar validation: subsecond values cannot change the day before integer offset conversion.
create function incargo_admin.accounting_bogota_day(input_ts text) returns text
language plpgsql stable strict security invoker set search_path='' as $date$
declare m text[]; local_day date; z text; offset_minutes int; utc_clock timestamp; output_day date;
begin
 if length(input_ts)>40 then return null; end if;
 m:=regexp_match(input_ts,'^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([01][0-9]|2[0-3]):([0-5][0-9])(?::([0-5][0-9])(?:[.][0-9]+)?)?(Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9]))?$');
 if m is null or m[1]='0000' then return null; end if;
 local_day:=make_date(m[1]::int,m[2]::int,m[3]::int);
 if m[4] is null then return input_ts; end if;
 z:=m[7]; offset_minutes:=case when z='Z' then 0 else (case when left(z,1)='-' then -1 else 1 end)*(substr(z,2,2)::int*60+right(z,2)::int) end;
 utc_clock:=local_day::timestamp + make_interval(hours=>m[4]::int,mins=>m[5]::int-offset_minutes,secs=>coalesce(m[6]::int,0));
 output_day:=((utc_clock at time zone 'UTC') at time zone 'America/Bogota')::date;
 if extract(year from output_day) not between 1 and 9999 then return null; end if;
 return to_char(output_day,'YYYY-MM-DD');
exception when datetime_field_overflow or invalid_datetime_format then return null;
end $date$;
revoke all on function incargo_admin.accounting_bogota_day(text) from public,anon,authenticated;
create or replace function public.incargo_accounting_affiliations(
  p_query text default '', p_date text default '', p_page integer default 0, p_id text default null
) returns jsonb
language plpgsql stable security definer set search_path='' as $body$
declare v_list jsonb; v_detail jsonb; v_last timestamptz; v_stale boolean;
begin
  if not exists(
    select 1 from incargo_admin.inspection_readers a join auth.users u on u.id=a.user_id
    where a.user_id=auth.uid() and u.email_confirmed_at is not null
      and lower(u.email)='contabilidad@incargo.co'
      and u.is_anonymous is false and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= now())
  ) then raise exception 'Sin acceso a vinculaciones' using errcode='42501'; end if;
  if p_query is null or length(p_query)>100 or p_date is null
     or (p_date<>'' and p_date !~ '^\d{4}-\d{2}-\d{2}$')
     or p_page is null or p_page not between 0 and 10000
     or (p_id is not null and p_id !~ '^[0-9a-f]{64}$')
  then raise exception 'Filtro no válido' using errcode='22023'; end if;
  select s.last_success,s.last_error is not null or s.last_success is null or s.last_success<now()-interval '10 minutes'
  into v_last,v_stale from incargo_admin.sync_state s where s.kind='affiliations';

  if p_id is not null then
    select jsonb_build_object('id',d.hash,'registrationDay',incargo_admin.accounting_bogota_day(z.payload->>'ts'),'fields',(
      select coalesce(jsonb_object_agg(f,left(z.payload->>f,400)),'{}'::jsonb)
      from unnest(array['ts','nombreCompleto','tipoVinculacion','tipoVinculacionOtro','tipoIdentificacion',
        'numeroIdentificacion','aceptaContrato','versionContrato']) f
    )) into v_detail
    from incargo_admin.documents d
    left join incargo_admin.revisions r on r.kind=d.kind and r.hash=d.hash and r.revision=d.current_revision
    cross join lateral (select coalesce(r.payload,d.original_payload) payload) z
    where d.kind='affiliations' and d.hash=p_id;
    return jsonb_build_object('record',v_detail,'lastSync',v_last,'stale',coalesce(v_stale,true));
  end if;

  select coalesce(jsonb_agg(e.summary order by e.captured_at desc,e.hash desc),'[]'::jsonb)
  into v_list from (
    select d.captured_at,d.hash,jsonb_build_object('id',d.hash,'registrationDay',incargo_admin.accounting_bogota_day(z.payload->>'ts'),'ts',left(z.payload->>'ts',40),
      'nombreCompleto',left(z.payload->>'nombreCompleto',120),'tipoVinculacion',left(z.payload->>'tipoVinculacion',120)) summary
    from incargo_admin.documents d
    left join incargo_admin.revisions r on r.kind=d.kind and r.hash=d.hash and r.revision=d.current_revision
    cross join lateral (select coalesce(r.payload,d.original_payload) payload) z
    where d.kind='affiliations'
      and (p_date='' or incargo_admin.accounting_bogota_day(z.payload->>'ts')=p_date)
      and (p_query='' or strpos(lower(concat_ws(' ',z.payload->>'nombreCompleto',z.payload->>'numeroIdentificacion',
                       z.payload->>'tipoVinculacion',z.payload->>'tipoVinculacionOtro')),lower(p_query))>0)
    order by d.captured_at desc,d.hash desc limit 21 offset (p_page * 20)
  ) e;
  return jsonb_build_object('records',case when jsonb_array_length(v_list)>20 then v_list-20 else v_list end,
    'hasMore',jsonb_array_length(v_list)>20,'lastSync',v_last,'stale',coalesce(v_stale,true));
end
$body$;
commit;
