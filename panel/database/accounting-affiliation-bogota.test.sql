-- Synthetic regression cases only. Run locally after the accounting migrations.
-- No participant or document table is queried. The day must not depend on the SQL session timezone.
begin;
do $$
declare zone text; mismatch boolean;
begin
 foreach zone in array array['UTC','America/Los_Angeles','Asia/Tokyo'] loop
  perform set_config('TimeZone',zone,true);
  select bool_or(incargo_admin.accounting_bogota_day(ts) is distinct from expected) into mismatch
  from (values
    ('2026-12-09T02:30:00Z','2026-12-08'),
    ('2026-12-09T04:59:59.9999999Z','2026-12-08'),
    ('2026-12-09T05:00:00Z','2026-12-09'),
    ('2026-12-09T06:30:00+04:00','2026-12-08'),
    ('2026-12-08T22:15:00-07:00','2026-12-09'),
    ('2026-12-09','2026-12-09'),
    ('2024-02-29','2024-02-29'),
    ('2026-02-29',null),('2026-02-30T10:00:00Z',null),
    ('2026-12-09T02:30:00',null),('09/12/2026',null),
    ('2026-12-09T25:00:00Z',null),('2026-12-09T10:07:00+24:00',null),(null,null)
  ) tests(ts,expected);
  if mismatch then raise exception 'Accounting registration day mismatch in %',zone; end if;
 end loop;
 if has_function_privilege('anon','incargo_admin.accounting_bogota_day(text)','execute')
    or has_function_privilege('authenticated','incargo_admin.accounting_bogota_day(text)','execute') then
   raise exception 'Accounting day helper must not be publicly callable';
 end if;
end $$;
rollback;
