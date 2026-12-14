-- Pilot workspace only. Does not touch finance, live journals, DIAN or existing roles.
create schema incargo_puc_pilot;
revoke all on schema incargo_puc_pilot from public,anon,authenticated,service_role;

create table incargo_puc_pilot.access(actor uuid primary key, enabled boolean not null default true);
create table incargo_puc_pilot.plans (
 id bigint generated always as identity primary key, source text not null check(length(source) between 1 and 120),
 digest text not null unique, accounts jsonb not null, actor uuid not null, created_at timestamptz not null default now()
);
create table incargo_puc_pilot.head(singleton boolean primary key default true check(singleton), plan_id bigint references incargo_puc_pilot.plans, rev integer not null default 0 check(rev>=0));
insert into incargo_puc_pilot.head(singleton) values(true);
create table incargo_puc_pilot.rules(
 plan_id bigint not null references incargo_puc_pilot.plans, concept text not null, label text not null,
 debit text not null, credit text not null, primary key(plan_id,concept), check(debit<>credit)
);
create table incargo_puc_pilot.drafts(
 request_id uuid primary key, actor uuid not null, plan_id bigint not null references incargo_puc_pilot.plans, rule_revision integer not null,
 reference text not null, lines_input jsonb not null, entries jsonb not null, total_minor bigint not null check(total_minor>0),
 created_at timestamptz not null default now()
);
create table incargo_puc_pilot.audit(
 id bigint generated always as identity primary key, actor uuid not null, action text not null, details jsonb not null, created_at timestamptz not null default now()
);
alter table incargo_puc_pilot.access enable row level security;
alter table incargo_puc_pilot.plans enable row level security;
alter table incargo_puc_pilot.head enable row level security;
alter table incargo_puc_pilot.rules enable row level security;
alter table incargo_puc_pilot.drafts enable row level security;
alter table incargo_puc_pilot.audit enable row level security;
revoke all on all tables in schema incargo_puc_pilot from public,anon,authenticated,service_role;

create function incargo_puc_pilot.actor() returns uuid
language plpgsql security definer set search_path='' as $f$
declare who uuid := auth.uid();
begin
 if who is null or not exists(
  select 1 from incargo_puc_pilot.access a join public.incargo_memberships m on m.user_id=a.actor
  join auth.users u on u.id=a.actor
  where a.actor=who and a.enabled and m.role='operations' and u.email_confirmed_at is not null and not u.is_anonymous
 ) then raise exception using errcode='42501',message='Piloto contable no habilitado para esta cuenta.'; end if;
 return who;
end $f$;

create function incargo_puc_pilot.normalize_concept(s text) returns text
language sql immutable strict set search_path=''
as $f$ select pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.translate(pg_catalog.btrim(s),'áéíóúüñÁÉÍÓÚÜÑ','aeiouunaeiouun')),'[[:space:]]+',' ','g') $f$;

create function incargo_puc_pilot.install_plan(who uuid,p_accounts jsonb,p_source text,p_expected_rev integer) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare h incargo_puc_pilot.head%rowtype; fp text; selected_plan bigint; clean jsonb;
begin
 if who is null or jsonb_typeof(p_accounts) is distinct from 'array' or coalesce(length(btrim(p_source)),0) not between 1 and 120
 then raise exception using errcode='22023',message='Formato de plan no válido.'; end if;
 if jsonb_array_length(p_accounts) not between 1 and 2000 or octet_length(p_accounts::text)>350000 then
  raise exception using errcode='22023',message='Cantidad de cuentas no válida.'; end if;
 if exists(select 1 from jsonb_array_elements(p_accounts) a where
   jsonb_typeof(a) is distinct from 'object' or jsonb_typeof(a->'code') is distinct from 'string' or
   jsonb_typeof(a->'name') is distinct from 'string' or jsonb_typeof(a->'nature') is distinct from 'string' or
   coalesce(a->>'code','') !~ '^[1-9][0-9]{0,11}$' or length(btrim(a->>'name')) not between 1 and 160 or
   (a->>'name') ~ '[[:cntrl:]]' or a->>'nature' not in ('D','C')) then
  raise exception using errcode='22023',message='Hay cuentas sin código, nombre o naturaleza válida.'; end if;
 if (select count(distinct a->>'code') from jsonb_array_elements(p_accounts) a) <> jsonb_array_length(p_accounts) then
  raise exception using errcode='22023',message='El plan contiene códigos repetidos.'; end if;

 -- Preserve code, name and debit/credit nature only. Do not infer posting permissions,
 -- bank routing, account metadata or tax flags from an incomplete workbook.
 select jsonb_agg(jsonb_build_object('code', a->>'code','name',btrim(a->>'name'),'nature',a->>'nature',
 'candidate',length(a->>'code')>=6 and left(a->>'code',1) in ('1','2','3','4','5','6','7') and not exists(
  select 1 from jsonb_array_elements(p_accounts) b where length(b->>'code')>length(a->>'code')
   and left(b->>'code',length(a->>'code'))=a->>'code')) order by a->>'code')
 into clean from jsonb_array_elements(p_accounts) a;
 fp := encode(sha256(convert_to(clean::text,'UTF8')),'hex');
 select * into h from incargo_puc_pilot.head where singleton for update;
 select p.id into selected_plan from incargo_puc_pilot.plans p where p.digest=fp;
 if selected_plan is not null and h.plan_id=selected_plan then return jsonb_build_object('status','unchanged','rev',h.rev,'plan',selected_plan); end if;
 if p_expected_rev is null or p_expected_rev<>h.rev then raise exception using errcode='40001',message='La configuración cambió. Actualiza antes de guardar.'; end if;
 if selected_plan is null then
  insert into incargo_puc_pilot.plans(source,digest,accounts,actor) values(btrim(p_source),fp,clean,who) returning id into selected_plan;
 end if;
 update incargo_puc_pilot.head set plan_id=selected_plan,rev=rev+1 where singleton;
 insert into incargo_puc_pilot.audit(actor,action,details) values(who,'select_draft_plan',jsonb_build_object('plan',selected_plan,'rows',jsonb_array_length(clean)));
 return jsonb_build_object('status','stored','rev',h.rev+1,'plan',selected_plan);
end $f$;

create function public.incargo_puc_pilot_import(p_accounts jsonb,p_source text,p_expected_rev integer) returns jsonb
language plpgsql security definer set search_path='' as $f$
begin return incargo_puc_pilot.install_plan(incargo_puc_pilot.actor(),p_accounts,p_source,p_expected_rev); end $f$;

create function public.incargo_puc_pilot_available() returns boolean
language plpgsql security definer set search_path='' as $f$
begin
 perform incargo_puc_pilot.actor();
 return true;
exception when insufficient_privilege then return false;
end $f$;

create function public.incargo_puc_pilot_snapshot() returns jsonb
language plpgsql security definer set search_path='' as $f$
declare result jsonb;
begin
 perform incargo_puc_pilot.actor();
 select jsonb_build_object('mode','draft_only','revision',h.rev,'plan',p.id,'source',p.source,'fingerprint',p.digest,
 'accounts',coalesce(p.accounts,'[]'::jsonb),'rules',coalesce((
   select jsonb_agg(to_jsonb(r) - 'plan_id' order by r.concept) from incargo_puc_pilot.rules r where r.plan_id=p.id),'[]'::jsonb),
 'drafts',coalesce((select jsonb_agg(to_jsonb(d) order by d.created_at desc) from (
   select request_id,reference,total_minor,created_at,plan_id from incargo_puc_pilot.drafts order by created_at desc limit 30
 ) d),'[]'::jsonb)) into result
 from incargo_puc_pilot.head h left join incargo_puc_pilot.plans p on h.plan_id=p.id where h.singleton;
 return result;
end $f$;

create function public.incargo_puc_pilot_save_rule(p_expected_rev integer,p_label text,p_debit text,p_credit text) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare who uuid := incargo_puc_pilot.actor(); h incargo_puc_pilot.head%rowtype; k text; old incargo_puc_pilot.rules%rowtype;
begin
 if coalesce(length(btrim(p_label)),0) not between 3 and 100 or p_label ~ '[[:cntrl:]]' or p_debit is null or p_credit is null or p_debit=p_credit then
  raise exception using errcode='22023',message='Indica un concepto y dos cuentas distintas.'; end if;
 k:=incargo_puc_pilot.normalize_concept(p_label);
 select * into h from incargo_puc_pilot.head where singleton for update;
 if h.plan_id is null or p_expected_rev is null or p_expected_rev<>h.rev then raise exception using errcode='40001',message='Actualiza el plan y las reglas antes de guardar.'; end if;
 if (select count(*) from incargo_puc_pilot.plans p cross join lateral jsonb_array_elements(p.accounts) a
     where p.id=h.plan_id and a->>'code' in(p_debit,p_credit) and a->'candidate'='true'::jsonb)<>2 then
  raise exception using errcode='22023',message='Selecciona dos cuentas de movimiento candidatas del plan actual.'; end if;
 select * into old from incargo_puc_pilot.rules where plan_id=h.plan_id and concept=k;
 if found and old.debit=p_debit and old.credit=p_credit and old.label=btrim(p_label) then return jsonb_build_object('status','unchanged','rev',h.rev); end if;
 if not found and (select count(*) from incargo_puc_pilot.rules where plan_id=h.plan_id)>=150 then
  raise exception using errcode='22023',message='El piloto admite hasta 150 reglas por plan.'; end if;
 insert into incargo_puc_pilot.rules(plan_id,concept,label,debit,credit) values(h.plan_id,k,btrim(p_label),p_debit,p_credit)
 on conflict(plan_id,concept) do update set label=excluded.label,debit=excluded.debit,credit=excluded.credit;
 update incargo_puc_pilot.head set rev=rev+1 where singleton;
 insert into incargo_puc_pilot.audit(actor,action,details) values(who,'save_draft_rule',
 jsonb_build_object('plan',h.plan_id,'concept',k,'oldDebit',old.debit,'oldCredit',old.credit,'debit',p_debit,'credit',p_credit));
 return jsonb_build_object('status','saved','rev',h.rev+1);
end $f$;

create function public.incargo_puc_pilot_make_draft(p_request uuid,p_expected_rev integer,p_reference text,p_lines jsonb,p_save boolean) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare who uuid := incargo_puc_pilot.actor(); h incargo_puc_pilot.head%rowtype; old incargo_puc_pilot.drafts%rowtype;
 x jsonb; rows jsonb:='[]'; line_label text; value_minor bigint; total bigint:=0; cr record;
begin
 if coalesce(length(btrim(p_reference)),0) not between 2 and 70 or p_reference ~ '[[:cntrl:]]' or
  jsonb_typeof(p_lines) is distinct from 'array' or p_save is null or (p_save and p_request is null) then
  raise exception using errcode='22023',message='Referencia o líneas del borrador no válidas.'; end if;
 if jsonb_array_length(p_lines) not between 1 and 30 or octet_length(p_lines::text)>12000 then
  raise exception using errcode='22023',message='Incluye entre 1 y 30 líneas por borrador.'; end if;
 select * into h from incargo_puc_pilot.head where singleton for share;
 if p_save then
  select * into old from incargo_puc_pilot.drafts where request_id=p_request;
  if found then
   if old.actor=who and old.reference=btrim(p_reference) and old.lines_input=p_lines and old.rule_revision=p_expected_rev then
    return jsonb_build_object('status','saved','id',old.request_id,'revision',old.rule_revision,'plan',old.plan_id,'entries',old.entries,'total_minor',old.total_minor,'reference',old.reference);
   end if;
   raise exception using errcode='23505',message='La solicitud ya tiene otro contenido. Vuelve a previsualizar.';
  end if;
 end if;
 if h.plan_id is null or p_expected_rev is null or p_expected_rev<>h.rev then raise exception using errcode='40001',message='El plan o las reglas cambiaron. Actualiza y revisa de nuevo.'; end if;
 for x in select value from jsonb_array_elements(p_lines) loop
  line_label:=btrim(x->>'concept');
  if jsonb_typeof(x) is distinct from 'object' then raise exception using errcode='22023',message='Línea no válida.'; end if;
  if (select count(*) from jsonb_object_keys(x))<>3 or not (x ?& array['concept','minor','source']) then
   raise exception using errcode='22023',message='La línea contiene campos no permitidos.'; end if;
  if jsonb_typeof(x) is distinct from 'object' or coalesce(length(line_label),0) not between 3 and 100 or
    line_label ~ '[[:cntrl:]]' or coalesce(x->>'minor','') !~ '^[1-9][0-9]{0,11}$' or
    coalesce(x->>'source','') not in ('manual','xml') then
   raise exception using errcode='22023',message='Alguna línea tiene un concepto, valor u origen inválido.'; end if;
  value_minor:=(x->>'minor')::bigint;
  select r.debit,r.credit into cr from incargo_puc_pilot.rules r where r.plan_id=h.plan_id and r.concept=incargo_puc_pilot.normalize_concept(line_label);
  if not found then raise exception using errcode='22023',message='Hay conceptos sin regla. Configúralos antes de continuar.'; end if;
  rows:=rows||jsonb_build_array(
   jsonb_build_object('concept',line_label,'source',x->>'source','code',cr.debit,'debit_minor',value_minor,'credit_minor',0),
   jsonb_build_object('concept',line_label,'source',x->>'source','code',cr.credit,'debit_minor',0,'credit_minor',value_minor));
  total:=total+value_minor;
 end loop;
 if p_save then
  insert into incargo_puc_pilot.drafts(request_id,actor,plan_id,rule_revision,reference,lines_input,entries,total_minor)
   values(p_request,who,h.plan_id,h.rev,btrim(p_reference),p_lines,rows,total) on conflict do nothing;
  if found then
   insert into incargo_puc_pilot.audit(actor,action,details) values(who,'store_draft',jsonb_build_object('id',p_request,'plan',h.plan_id,'revision',h.rev));
  else
   select * into old from incargo_puc_pilot.drafts where request_id=p_request;
   if not found or old.actor<>who or old.reference<>btrim(p_reference) or old.lines_input<>p_lines or old.rule_revision<>p_expected_rev then
    raise exception using errcode='23505',message='La solicitud ya tiene otro contenido. Vuelve a previsualizar.'; end if;
  end if;
 end if;
 return jsonb_build_object('status',case when p_save then 'saved' else 'preview' end,'id',case when p_save then p_request else null end,
 'revision',h.rev,'plan',h.plan_id,'reference',btrim(p_reference),'entries',rows,'total_minor',total);
end $f$;

create function public.incargo_puc_pilot_draft(p_request uuid) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare d incargo_puc_pilot.drafts%rowtype;
begin
 perform incargo_puc_pilot.actor();
 select * into d from incargo_puc_pilot.drafts where request_id=p_request;
 if not found then raise exception using errcode='P0002',message='Borrador no disponible.'; end if;
 return jsonb_build_object('status','saved','id',d.request_id,'revision',d.rule_revision,'plan',d.plan_id,
 'reference',d.reference,'entries',d.entries,'total_minor',d.total_minor);
end $f$;

revoke all on all functions in schema incargo_puc_pilot from public,anon,authenticated,service_role;
revoke all on function public.incargo_puc_pilot_import(jsonb,text,integer), public.incargo_puc_pilot_available(), public.incargo_puc_pilot_snapshot(),
 public.incargo_puc_pilot_save_rule(integer,text,text,text), public.incargo_puc_pilot_make_draft(uuid,integer,text,jsonb,boolean),
 public.incargo_puc_pilot_draft(uuid) from public,anon,authenticated,service_role;
grant execute on function public.incargo_puc_pilot_import(jsonb,text,integer), public.incargo_puc_pilot_available(), public.incargo_puc_pilot_snapshot(),
 public.incargo_puc_pilot_save_rule(integer,text,text,text), public.incargo_puc_pilot_make_draft(uuid,integer,text,jsonb,boolean),
 public.incargo_puc_pilot_draft(uuid) to authenticated;
