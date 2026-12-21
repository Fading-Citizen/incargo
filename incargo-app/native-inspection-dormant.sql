begin;

-- Additive only: legacy snapshots, sync and corrections are untouched.
create table incargo_admin.native_inspections (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  request_id uuid not null unique,
  received_at timestamptz not null default statement_timestamp(),
  form_date date not null,
  verification text not null check (verification in ('turnstile','rate-limited')),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 520000)
);
alter table incargo_admin.native_inspections enable row level security;
revoke all on incargo_admin.native_inspections from public, anon, authenticated, service_role;
create index native_inspections_date_idx on incargo_admin.native_inspections (form_date desc, received_at desc, id desc);
create trigger native_inspections_immutable before update or delete on incargo_admin.native_inspections
for each row execute function incargo_admin.immutable();

create table incargo_admin.native_inspection_rate (
  period timestamptz not null,
  bucket text not null,
  count integer not null check(count > 0),
  bytes bigint not null check(bytes > 0),
  primary key(period,bucket)
);
alter table incargo_admin.native_inspection_rate enable row level security;
revoke all on incargo_admin.native_inspection_rate from public, anon, authenticated, service_role;

create function public.incargo_native_inspection_submit(p_request uuid, p_payload jsonb, p_bucket text, p_verification text, p_relay_digest text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  saved incargo_admin.native_inspections;
  p record;
  v_date date;
  v_period timestamptz;
  v_count integer;
  v_day timestamptz;
  v_bytes bigint;
  v_size integer;
begin
  if p_verification is null or p_verification not in ('turnstile','rate-limited')
     or p_request is null or p_request::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     or p_bucket is null or p_bucket !~ '^[0-9a-f]{64}$'
     or p_payload is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 520000
     or coalesce(p_payload->>'fecha','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or length(btrim(coalesce(p_payload->>'placa',''))) not between 1 and 24
     or length(btrim(coalesce(p_payload->>'conductor',''))) not between 1 and 160
     or length(btrim(coalesce(p_payload->>'licencia',''))) not between 1 and 80
     or length(btrim(coalesce(p_payload->>'ciudad',''))) not between 1 and 120
     or length(btrim(coalesce(p_payload->>'empresa',''))) not between 1 and 160
     or length(btrim(coalesce(p_payload->>'claseVehiculo',''))) not between 1 and 40
     or coalesce(p_payload->>'firma','') !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$'
     or length(p_payload->>'firma') > 65000
     or jsonb_typeof(p_payload->'fotos') is distinct from 'array'
     or jsonb_typeof(p_payload->'items') is distinct from 'array'
     or jsonb_typeof(p_payload->'tipoTransporte') is distinct from 'array'
  then raise exception 'Invalid inspection input' using errcode='22023'; end if;
  if jsonb_array_length(p_payload->'fotos') > 6
     or jsonb_array_length(p_payload->'items') > 100 or jsonb_array_length(p_payload->'tipoTransporte') > 2
  then raise exception 'Invalid inspection arrays' using errcode='22023'; end if;
  for p in select value from jsonb_array_elements_text(p_payload->'fotos') loop
    if p.value is null or length(p.value)>65000 or p.value !~ '^data:image/jpeg;base64,[A-Za-z0-9+/]+=*$' then
      raise exception 'Invalid inspection photo' using errcode='22023';
    end if;
  end loop;
  if p_relay_digest is null or p_relay_digest !~ '^[0-9a-f]{64}$' or not exists (
    select 1 from incargo_admin.native_inspection_gate g where g.singleton and g.enabled
      and g.relay_digest=p_relay_digest and g.verification=p_verification
  ) then raise exception 'Inspection intake is not enabled' using errcode='42501'; end if;
  v_date := (p_payload->>'fecha')::date;

  -- Serialize this very short function across instances and pool connections.
  -- A response lost after commit is safely replayable, even at the rate limit.
  perform pg_advisory_xact_lock(hashtextextended('incargo-native-inspection-intake-v1', 0));
  select * into saved from incargo_admin.native_inspections where request_id = p_request;
  if found then
    if saved.payload is distinct from p_payload then
      raise exception 'Request already used with different inspection' using errcode='23505';
    end if;
    return jsonb_build_object('id',saved.id,'requestId',saved.request_id,'receivedAt',saved.received_at,'replayed',true);
  end if;

  v_period := date_bin(interval '10 minutes', clock_timestamp(), '2000-01-01 00:00:00+00'::timestamptz);
  v_day := date_bin(interval '1 day', clock_timestamp(), '2000-01-01 00:00:00+00'::timestamptz);
  v_size := octet_length(p_payload::text);
  delete from incargo_admin.native_inspection_rate where period < v_day - interval '1 day';
  insert into incargo_admin.native_inspection_rate as r(period,bucket,count,bytes)
  values (v_period, 'global-window', 1, v_size) on conflict(period,bucket)
    do update set count=r.count+1,bytes=r.bytes+v_size returning count,bytes into v_count,v_bytes;
  if v_count > 100 or v_bytes > 15000000 then raise exception 'Intake rate limit' using errcode='P6301'; end if;
  insert into incargo_admin.native_inspection_rate as r(period,bucket,count,bytes)
  values (v_period, 'client-window:'||p_bucket, 1, v_size) on conflict(period,bucket)
    do update set count=r.count+1,bytes=r.bytes+v_size returning count,bytes into v_count,v_bytes;
  if v_count > 12 or v_bytes > 3500000 then raise exception 'Intake rate limit' using errcode='P6301'; end if;
  insert into incargo_admin.native_inspection_rate as r(period,bucket,count,bytes)
  values (v_day, 'global-day', 1, v_size) on conflict(period,bucket)
    do update set count=r.count+1,bytes=r.bytes+v_size returning count,bytes into v_count,v_bytes;
  if v_count > 200 or v_bytes > 50000000 then raise exception 'Intake rate limit' using errcode='P6301'; end if;
  insert into incargo_admin.native_inspection_rate as r(period,bucket,count,bytes)
  values (v_day, 'client-day:'||p_bucket, 1, v_size) on conflict(period,bucket)
    do update set count=r.count+1,bytes=r.bytes+v_size returning count,bytes into v_count,v_bytes;
  if v_count > 30 or v_bytes > 9000000 then raise exception 'Intake rate limit' using errcode='P6301'; end if;

  insert into incargo_admin.native_inspections(id,request_id,form_date,verification,payload)
  values (encode(sha256(convert_to('incargo-native-inspection-v1:'||p_request::text,'UTF8')),'hex'),
          p_request,v_date,p_verification,p_payload)
  returning * into saved;
  return jsonb_build_object('id',saved.id,'requestId',saved.request_id,'receivedAt',saved.received_at,'replayed',false);
end
$$;
revoke all on function public.incargo_native_inspection_submit(uuid,jsonb,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.incargo_native_inspection_submit(uuid,jsonb,text,text,text) to service_role;

-- An operations member can see one authorized original/evidence set, not
-- somebody with a public receipt or a customer account. The list stays small.
create function public.incargo_native_inspection_operations(
  p_query text default '', p_date text default '', p_page integer default 0, p_id text default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb; r incargo_admin.native_inspections;
begin
  perform incargo_admin.require_operations();
  if p_query is null or length(p_query)>100 or p_date is null
     or (p_date<>'' and p_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
     or p_page is null or p_page not between 0 and 10000
     or (p_id is not null and p_id !~ '^[0-9a-f]{64}$')
  then raise exception 'Invalid inspection filter' using errcode='22023'; end if;
  if p_id is not null then
    select * into r from incargo_admin.native_inspections where id=p_id;
    if not found then return jsonb_build_object('record',null); end if;
    return jsonb_build_object('record',jsonb_build_object('id',r.id,'receivedAt',r.received_at,'verification',r.verification,'data',r.payload));
  end if;
  select coalesce(jsonb_agg(e.summary order by e.form_date desc,e.received_at desc,e.id desc),'[]'::jsonb)
  into result from (
    select n.id,n.form_date,n.received_at,
      jsonb_build_object('id',n.id,'fecha',n.form_date,'receivedAt',n.received_at,'placa',left(n.payload->>'placa',40),
        'conductor',left(n.payload->>'conductor',120),'ciudad',left(n.payload->>'ciudad',120)) summary
    from incargo_admin.native_inspections n
    where (p_date='' or n.form_date=nullif(p_date,'')::date)
      and (p_query='' or strpos(lower(concat_ws(' ',n.payload->>'placa',n.payload->>'conductor',n.payload->>'ciudad')),lower(p_query))>0)
    order by n.form_date desc,n.received_at desc,n.id desc limit 21 offset (p_page * 20)
  ) e;
  return jsonb_build_object('records',case when jsonb_array_length(result)>20 then result-20 else result end,
     'hasMore',jsonb_array_length(result)>20);
end
$$;
revoke all on function public.incargo_native_inspection_operations(text,text,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.incargo_native_inspection_operations(text,text,integer,text) to authenticated;


-- One explicitly armed server-to-server intake gate, dormant with no row.
-- Only a digest of the high-entropy relay secret belongs here; never plaintext.
create table incargo_admin.native_inspection_gate (
  singleton boolean primary key default true check(singleton),
  relay_digest text not null check(relay_digest ~ '^[0-9a-f]{64}$'),
  enabled boolean not null default false,
  environment text not null check(environment in ('production','preview')),
  hostname text not null check(hostname ~ '^[a-z0-9.-]{1,253}$'),
  verification text not null check(verification in ('turnstile','rate-limited'))
);
alter table incargo_admin.native_inspection_gate enable row level security;
revoke all on incargo_admin.native_inspection_gate from public,anon,authenticated,service_role;
create function public.incargo_native_inspection_gate(p_digest text)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce((
    select jsonb_build_object('mode',g.environment,'hostname',g.hostname,'verification',g.verification)
    from incargo_admin.native_inspection_gate g
    where g.singleton and g.enabled and g.relay_digest=p_digest
      and p_digest ~ '^[0-9a-f]{64}$'
  ),'{}'::jsonb)
$$;
revoke all on function public.incargo_native_inspection_gate(text) from public,anon,authenticated,service_role;
grant execute on function public.incargo_native_inspection_gate(text) to service_role;

commit;
