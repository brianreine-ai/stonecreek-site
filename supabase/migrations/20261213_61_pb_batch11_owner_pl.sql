-- Batch 11 (Dec 13): A220 Community P&L summary / PM P&L statement and A222 P&L by property are owner financials: registered owner-only.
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
                  'pl_summary','pl_by_property') then
    new.audience := 'owner';
  end if;
  return new;
end $function$;
update public.pb_reports set audience = 'owner' where kind in ('pl_summary','pl_by_property') and audience <> 'owner';
