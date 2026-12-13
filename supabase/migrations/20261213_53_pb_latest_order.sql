-- latest report per kind: same as-of date -> the later export (file names start with the export time)
create or replace view public.pb_latest_reports with (security_invoker = true) as
  select distinct on (property_id, kind) id, property_id, code, kind, title, file_name, as_of, period_start, period_end, audience, status, row_count, checks, loaded_at
  from public.pb_reports
  where status = 'parsed'
  order by property_id, kind, as_of desc nulls last, printed_on desc nulls last, file_name desc;
revoke all on public.pb_latest_reports from anon;
