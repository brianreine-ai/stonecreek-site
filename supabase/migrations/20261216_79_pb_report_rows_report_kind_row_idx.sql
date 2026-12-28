-- Dec 16 2026 (purely additive): speeds up the staff report pages (pbview.js rowsOf), which page through one report's rows
-- with report_id = ? AND kind = ? ORDER BY row_no LIMIT 1000 OFFSET n. The existing (report_id, row_no) index could not serve the
-- kind filter in order, so every page read and sorted the whole report (up to ~15k rows). No data is changed.
create index if not exists pb_report_rows_report_kind_row on public.pb_report_rows (report_id, kind, row_no);
