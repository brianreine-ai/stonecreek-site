-- Batch 10 (Dec 13): A165 income/expense, A166 community revenue, A175 P&L detail are owner financials: registered owner-only.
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
                  'income_expense_12mo','community_revenue','pl_detail') then
    new.audience := 'owner';
  end if;
  return new;
end $function$;
update public.pb_reports set audience = 'owner' where kind in ('income_expense_12mo','community_revenue','pl_detail') and audience <> 'owner';
