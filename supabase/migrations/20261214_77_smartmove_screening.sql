-- SmartMove applicant-pays screening step (preview only UI, Dec 14 2026). Additive: two nullable columns on move_in_checklists.
-- Status, bundle. Report reference = screening_report_no, result = screening_recommendation, date = screening_done_on / screening_ordered_on.
-- No SSN, no credit score stored.
alter table public.move_in_checklists add column if not exists smartmove_status text;
alter table public.move_in_checklists add column if not exists smartmove_bundle text;
alter table public.move_in_checklists drop constraint if exists move_in_checklists_smartmove_status_chk;
alter table public.move_in_checklists add constraint move_in_checklists_smartmove_status_chk
  check (smartmove_status is null or smartmove_status in ('not_sent','invited','applicant_completed','reviewed'));
alter table public.move_in_checklists drop constraint if exists move_in_checklists_smartmove_bundle_chk;
alter table public.move_in_checklists add constraint move_in_checklists_smartmove_bundle_chk
  check (smartmove_bundle is null or smartmove_bundle in ('basic','plus_credit','income_id','premium'));
