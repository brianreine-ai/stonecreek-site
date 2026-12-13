-- Batches 2-6 (Dec 13): E102 EFT drafts and the B310/B311/B312 deposit summaries are bank-side money movement: owner-only.
create or replace function public.pb_reports_force_owner()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
  if new.kind in ('gl','trial_balance','bills','vendors','checks','bank_deposits','income_statement','budget','balance_sheet','cash_flow','owner_statement','journal','unknown',
                  'collections_activity','activity_consolidation','autopost_log','deposit_activity',
                  'eft_drafts','deposit_summary','deposit_summary_paylease','deposit_summary_propay') then
    new.audience := 'owner';
  end if;
  return new;
end $function$;
-- rows already loaded under these kinds (none yet) are moved to owner as well
update public.pb_reports set audience = 'owner' where kind in ('eft_drafts','deposit_summary','deposit_summary_paylease','deposit_summary_propay') and audience <> 'owner';
