-- Recover a small amount of inspection-source headroom without changing either
-- downstream read/write budget or the affiliation source cap. No data changes
-- at migration time. A later complete sync still checks every candidate record
-- and its board in the same rollback boundary as the immutable insertions.
begin;

create function incargo_admin.legacy_source_limit(p_kind text) returns integer
language sql immutable strict set search_path='' as $$
 select case p_kind when 'inspections' then 2800000 when 'affiliations' then 2500000 else 0 end
$$;
revoke all on function incargo_admin.legacy_source_limit(text) from public,anon,authenticated;

-- Fixed URL, GET only. No user-controlled destinations or credentials.
create or replace function incargo_admin.fetch_legacy(p_kind text) returns text
language plpgsql set search_path='' as $$
declare response incargo_http.http_response; target text;
begin
 if p_kind is null or p_kind not in ('inspections','affiliations') then raise exception 'Invalid kind';end if;
 target:='https://script.google.com/macros/s/AKfycbwTBTO-wMKFs9ogYH3qELSk8rx14WnWWy6mM6qIKu_dr0wsgWq-heR_Q1V9LvCKKoNp/exec?action='||case when p_kind='inspections' then 'list' else 'vinculaciones' end;
 perform incargo_http.http_set_curlopt('CURLOPT_CONNECTTIMEOUT_MS','3000');
 perform incargo_http.http_set_curlopt('CURLOPT_TIMEOUT_MS','10000');
 select * into response from incargo_http.http_get(target);
 perform incargo_http.http_reset_curlopt();
 if response.status<>200 or response.content is null then raise exception 'Source response failed';end if;
 if octet_length(response.content)>incargo_admin.legacy_source_limit(p_kind) then
  raise exception 'Source too large' using errcode='P6201';
 end if;
 return response.content;
exception when others or query_canceled then
 perform incargo_http.http_reset_curlopt();raise;
end$$;

-- Owner/cron entrypoint, never granted to app roles. actor is supplied only by
-- the authenticated wrapper; its role is rechecked after network and lock waits.
create or replace function incargo_admin.sync_legacy(p_kind text,p_actor uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare st incargo_admin.sync_state; raw text; rows json; row_value json; original text; h text; snapshot_hash text; hashes text[]:=array[]::text[]; n integer:=0; added integer:=0; changed integer; outcome text;
begin
 if p_kind is null or p_kind not in ('inspections','affiliations') then raise exception 'Invalid kind';end if;
 if p_actor is not null and not exists(select 1 from public.incargo_memberships where user_id=p_actor and role='operations') then raise exception 'Access denied' using errcode='42501';end if;
 if not pg_try_advisory_xact_lock(hashtextextended('legacy-sync:'||p_kind,0)) then return jsonb_build_object('busy',true);end if;
 select * into st from incargo_admin.sync_state where kind=p_kind;
 if st.last_attempt>clock_timestamp()-interval '60 seconds' then return jsonb_build_object('throttled',true);end if;
 update incargo_admin.sync_state set last_attempt=clock_timestamp() where kind=p_kind;
 begin
  raw:=incargo_admin.fetch_legacy(p_kind);
  if octet_length(raw)>incargo_admin.legacy_source_limit(p_kind) then
   raise exception 'Source too large' using errcode='P6201';
  end if;
  rows:=raw::json;
  if json_typeof(rows)<>'array' then raise exception 'Invalid source';end if;
  snapshot_hash:=encode(sha256(convert_to(raw,'UTF8')),'hex');
  perform pg_advisory_xact_lock(hashtextextended('legacy-size:'||p_kind,0));
  if p_actor is not null and not exists(select 1 from public.incargo_memberships where user_id=p_actor and role='operations') then raise exception 'Access denied' using errcode='42501';end if;
  insert into incargo_admin.source_snapshots(kind,hash,raw) values(p_kind,snapshot_hash,raw) on conflict do nothing;
  for row_value in select value from json_array_elements(rows) loop
   if json_typeof(row_value)<>'object' then raise exception 'Invalid source row';end if;
   original:=incargo_admin.compact_json(row_value);h:=encode(sha256(convert_to(original,'UTF8')),'hex');
   if h=any(hashes) then raise exception 'Duplicate source row';end if;
   hashes:=array_append(hashes,h);n:=n+1;
   insert into incargo_admin.documents(kind,hash,original_raw,original_payload,source_snapshot)
   values(p_kind,h,original,row_value::jsonb,snapshot_hash) on conflict do nothing;
   get diagnostics changed=row_count;added:=added+changed;
   insert into incargo_admin.snapshot_members(kind,snapshot,hash) values(p_kind,snapshot_hash,h) on conflict do nothing;
  end loop;
  if (select coalesce(sum(octet_length(coalesce(r.payload,d.original_payload)::text)),0) from incargo_admin.documents d left join incargo_admin.revisions r on r.kind=d.kind and r.hash=d.hash and r.revision=d.current_revision where d.kind=p_kind)>2700000 then raise exception 'Collection limit' using errcode='P6202';end if;
  update incargo_admin.sync_state set last_success=clock_timestamp(),last_error=null,snapshot=snapshot_hash,source_records=n,last_added=added where kind=p_kind;
  begin
   perform incargo_admin.check_board_size(p_kind);
  exception when string_data_right_truncation then
   raise exception 'Serialized board limit' using errcode='P6203';
  end;
 exception
  when insufficient_privilege then raise;
  when query_canceled then outcome:='SOURCE_TIMEOUT';
  when sqlstate 'P6201' then outcome:='SOURCE_RAW_LIMIT';
  when sqlstate 'P6202' then outcome:='SOURCE_COLLECTION_LIMIT';
  when sqlstate 'P6203' then outcome:='SOURCE_BOARD_LIMIT';
  when others then outcome:='SOURCE_UNAVAILABLE_OR_INVALID';
 end;
 -- The exception subtransaction rolled back ALL snapshot/doc writes; only the
 -- safe error code and attempt time survive. Never log source content/errors.
 if outcome is not null then update incargo_admin.sync_state set last_error=outcome,last_added=0 where kind=p_kind;end if;
 return jsonb_build_object('ok',outcome is null,'error',outcome,'added',case when outcome is null then added else 0 end);
end$$;

-- Existing sync role permissions persist on CREATE OR REPLACE.
revoke all on function incargo_admin.fetch_legacy(text),incargo_admin.sync_legacy(text,uuid) from public,anon,authenticated;
commit;
