-- Stage 3g (Dec 5, 2026): QuickBooks Online snapshot (READ-ONLY copy of book figures; nothing is ever written to QuickBooks).
-- Source: Cypress Developers QBO company, class "Stonecreek Apartments", via CData SELECT. Book figures, not bank balances.

create table public.qbo_monthly_income (
  id          bigint generated always as identity primary key,
  source_id   uuid not null references public.data_sources(id) on delete cascade,
  property_id uuid not null references public.properties(id),
  month       date not null,
  qbo_account text not null,
  qbo_class   text,
  amount      numeric(14,2) not null,
  line_count  integer,
  deposit_count integer,
  unique (source_id, month, qbo_account)
);
create index qbo_monthly_property_idx on public.qbo_monthly_income(property_id, month);

create table public.qbo_account_balances (
  id          bigint generated always as identity primary key,
  source_id   uuid not null references public.data_sources(id) on delete cascade,
  qbo_account_id text not null,
  acct_num    text,
  name        text not null,
  account_type text,
  balance     numeric(14,2),
  note        text
);
create index qbo_bal_source_idx on public.qbo_account_balances(source_id);

alter table public.qbo_monthly_income enable row level security;
alter table public.qbo_account_balances enable row level security;
create policy qbo_monthly_read on public.qbo_monthly_income for select to authenticated using ((select public.is_staff(array['admin','finance'])));
create policy qbo_bal_read on public.qbo_account_balances for select to authenticated using ((select public.is_staff(array['admin','finance'])));
revoke all on public.qbo_monthly_income, public.qbo_account_balances from anon, authenticated;
grant select on public.qbo_monthly_income, public.qbo_account_balances to authenticated;

-- PropertyBoss deposits by month closed (Stone Creek only)
create view public.pb_deposits_monthly with (security_invoker = true) as
select property_id, date_trunc('month', date_closed)::date as month, count(*) as deposit_count, sum(total) as total,
       sum(total) filter (where is_cash) as cash_total, sum(total) filter (where section like 'EFT%') as eft_total
from public.pb_deposits group by 1, 2;
grant select on public.pb_deposits_monthly to authenticated;

-- proposed QBO mapping for each charge type (Brian/Donna to confirm before any sync)
alter table public.charge_types add column if not exists qbo_account text;
update public.charge_types set qbo_account = case code
  when 'RENT' then 'Rental Income' when 'LATE' then '70300 Late Fees Income' when 'NSF' then 'NSF Income'
  when 'PET_DOG' then 'Rental Income' when 'PET_CAT' then 'Rental Income' when 'MOVE_OUT' then 'Rental Income'
  when 'DEPOSIT' then '24800 Tenant Security Deposits Held' when 'APP_FEE' then 'Rental Income'
  when 'CREDIT' then 'Rental Income' when 'REPAIR' then 'Rental Income' end;
grant update (qbo_account) on public.charge_types to authenticated;

-- (applied separately as stage3g_qbo_manager_read) Brian's login is 'manager', so managers can read the QBO snapshot too.
drop policy qbo_monthly_read on public.qbo_monthly_income; create policy qbo_monthly_read on public.qbo_monthly_income for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
drop policy qbo_bal_read on public.qbo_account_balances; create policy qbo_bal_read on public.qbo_account_balances for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
