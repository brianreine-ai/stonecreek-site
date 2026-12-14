-- Batch 14 (Dec 14): owner-only copies of the 12/14/2026 A410 rent roll and the Nov 2025-Nov 2026 / Nov 2026 B320 deposit summaries, loaded with --owner-copy.
-- Registered explicitly; any other '<kind>_owner' copy is also forced owner-only. Staff kinds rent_roll / receipts_by_charge are unchanged.
create or replace function public.pb_reports_force_owner()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if new.kind in ('gl','trial_balance','bills','vendors','checks','bank_deposits','income_statement','budget','balance_sheet','cash_flow','owner_statement','journal','unknown',
                  'collections_activity','activity_consolidation','autopost_log','deposit_activity',
                  'eft_drafts','deposit_summary','deposit_summary_paylease','deposit_summary_propay',
                  'deposit_transactions',
                  'income_expense_12mo','community_revenue','pl_detail',
                  'pl_summary','pl_by_property',
                  'rent_roll_owner','receipts_by_charge_owner')
     or new.kind like '%\_owner' then
    new.audience := 'owner';
  end if;
  return new;
end $function$;
