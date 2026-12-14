-- Batch 7 (Dec 13): B330 Transactions for a Deposit is bank-side: owner-only.
create or replace function public.pb_reports_force_owner()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if new.kind in ('gl','trial_balance','bills','vendors','checks','bank_deposits','income_statement','budget','balance_sheet','cash_flow','owner_statement','journal','unknown',
                  'collections_activity','activity_consolidation','autopost_log','deposit_activity',
                  'eft_drafts','deposit_summary','deposit_summary_paylease','deposit_summary_propay',
                  'deposit_transactions') then
    new.audience := 'owner';
  end if;
  return new;
end $function$;
update public.pb_reports set audience = 'owner' where kind = 'deposit_transactions' and audience <> 'owner';
