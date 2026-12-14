-- Batches 15/16 (Dec 14): PropertyBoss GL / accounting reports and birthday lists are owner-only (Brian's user id + brian@ email via pb_reports policies).
-- New kinds: subsidy_activity (A535), collections_recap (A540), recap_journal (A541), check_register (L380), gl_detail (L390), birthdays (A496).
-- balance_sheet (L311), owner_statement (O270/O273) and income_expense_12mo (A165) were already listed.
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
                  'subsidy_activity','collections_recap','recap_journal','check_register','gl_detail','birthdays')
     or new.kind like '%\_owner' then
    new.audience := 'owner';
  end if;
  return new;
end $function$;
