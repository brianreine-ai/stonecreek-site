-- Batch 17 (Dec 14): PropertyBoss 2026 income statement (L304) and EFT reconciliation (E101) are owner-only; B525 owner copies are deposit_batches_owner (also caught by '%_owner').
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
                  'rent_roll_owner','receipts_by_charge_owner',
                  'subsidy_activity','collections_recap','recap_journal','check_register','gl_detail','birthdays',
                  'income_statement_pb','eft_reconciliation','deposit_batches_owner')
     or new.kind like '%\_owner' then
    new.audience := 'owner';
  end if;
  return new;
end $function$;
