-- 20261226_83_qbo_deposit_summary (preview / stage1, Dec 26 2026). Brian approved building the QuickBooks deposit-summary export.
-- Additive and idempotent. QuickBooks stays READ-ONLY for us: this only prepares a CSV in QuickBooks Online journal-entry
-- import format (one balanced journal entry per Stripe payout, or per paid day until the payout is known).
-- Nothing here writes to QuickBooks.
--
-- 1. charge_types ADMIN_FEE -> Rental Income (same as APP_FEE).
-- 2. qbo_property_export: property -> QuickBooks class / Cypress export inclusion.
--      Stone Creek Apartments -> class "Stonecreek Apartments"
--      110 Sawmill Creek Rd, 56327 Frank Pichon Rd, 606 W Howze Beach Rd (Cypress houses) -> blank class
--      111 Sugar Mill Dr (owned personally by Colette Reine) -> excluded
-- 3. stripe_payments: Stripe fee / net / balance transaction / payout columns (filled by stripe-webhook).
-- 4. view qbo_deposit_summary: live, paid (succeeded) Stripe payments of Cypress Developers LLC properties only.

-- 1. Admin fee mapping
update public.charge_types
   set qbo_account = 'Rental Income'
 where code = 'ADMIN_FEE' and property_id is null and qbo_account is distinct from 'Rental Income';

-- 2. Property -> class / exclusion
create table if not exists public.qbo_property_export (
  property_id        uuid primary key references public.properties(id) on delete cascade,
  qbo_class          text check (qbo_class is null or char_length(qbo_class) <= 100),
  include_in_export  boolean not null default true,
  owning_entity      text,
  note               text,
  updated_at         timestamptz not null default now()
);
comment on table public.qbo_property_export is 'Property -> QuickBooks class and whether its Stripe deposits belong in the Cypress Developers LLC QuickBooks export. 111 Sugar Mill Dr is excluded (owned by Colette Reine).';
alter table public.qbo_property_export enable row level security;
revoke all on public.qbo_property_export from anon, authenticated;
grant select on public.qbo_property_export to authenticated;
drop policy if exists qbo_property_export_read on public.qbo_property_export;
create policy qbo_property_export_read on public.qbo_property_export for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance'])));

insert into public.qbo_property_export (property_id, qbo_class, include_in_export, owning_entity, note)
select p.id,
       case when p.code = 'stone-creek' then 'Stonecreek Apartments' else null end,
       case when p.code = 'sugarmill' or p.owning_entity is distinct from 'Cypress Developers LLC' then false else true end,
       p.owning_entity,
       case when p.code = 'stone-creek' then 'Class used on every Stone Creek line in QuickBooks'
            when p.code = 'sugarmill' then 'Excluded: 111 Sugar Mill Dr is owned personally by Colette Reine, not Cypress Developers LLC'
            else 'Cypress house: no QuickBooks class' end
  from public.properties p
 where p.code in ('stone-creek', 'sawmill-rd', 'frank-pichon', '606-cold-water-creek', 'sugarmill')
on conflict (property_id) do update
  set qbo_class = excluded.qbo_class, include_in_export = excluded.include_in_export,
      owning_entity = excluded.owning_entity, note = excluded.note, updated_at = now();

-- 3. Stripe settlement columns
alter table public.stripe_payments
  add column if not exists stripe_fee_cents integer check (stripe_fee_cents is null or stripe_fee_cents >= 0),
  add column if not exists stripe_net_cents integer,
  add column if not exists stripe_balance_transaction_id text check (stripe_balance_transaction_id is null or stripe_balance_transaction_id ~ '^txn_[A-Za-z0-9_]+$'),
  add column if not exists payout_id text check (payout_id is null or payout_id ~ '^po_[A-Za-z0-9_]+$'),
  add column if not exists payout_arrival_date date;
comment on column public.stripe_payments.stripe_fee_cents is 'Actual Stripe processing fee from the charge balance transaction, in cents. Null until the webhook records it.';
comment on column public.stripe_payments.stripe_net_cents is 'Net amount from the charge balance transaction (gross charged minus Stripe fee), in cents.';
comment on column public.stripe_payments.payout_id is 'Stripe payout (po_...) that paid this charge out to the bank, recorded on payout.paid.';
comment on column public.stripe_payments.payout_arrival_date is 'Date the Stripe payout arrives in the bank (QuickBooks journal date).';
create index if not exists stripe_payments_payout_idx on public.stripe_payments(payout_id) where payout_id is not null;
create index if not exists stripe_payments_bt_idx on public.stripe_payments(stripe_balance_transaction_id) where stripe_balance_transaction_id is not null;

-- 4. Deposit summary view (QuickBooks Online journal entry import columns)
create or replace view public.qbo_deposit_summary with (security_invoker = true) as
with base as (
  select p.id,
         coalesce(p.property_id, l.property_id,
                  (select a.property_id from public.applications a where a.id = p.application_id)) as property_id,
         case p.kind when 'application_fee' then 'APP_FEE' when 'rent' then 'RENT' when 'deposit' then 'DEPOSIT' else 'RENT' end as charge_code,
         p.amount_cents as base_cents,
         coalesce(p.processing_fee_cents, 0) as pass_cents,
         -- actual Stripe fee when the webhook has recorded it; otherwise the fee the payer paid (same published rates)
         coalesce(p.stripe_fee_cents, p.processing_fee_cents, 0) as fee_cents,
         p.stripe_fee_cents is null as fee_estimated,
         p.payout_id,
         coalesce(p.payout_arrival_date, (p.paid_at at time zone 'America/Chicago')::date, (p.created_at at time zone 'America/Chicago')::date) as jdate
    from public.stripe_payments p
    left join public.leases l on l.id = p.lease_id
   where p.livemode = true
     and p.status = 'succeeded'
     and ((select public.is_staff(array['admin','manager','finance'])) or (select public.is_owner()))
),
scoped as (
  select b.*,
         coalesce(nullif(ct.qbo_account, ''), 'Rental Income') as income_account,
         coalesce(x.qbo_class, '') as qbo_class,
         coalesce(b.payout_id, 'day:' || b.jdate::text) as grp
    from base b
    join public.properties pr on pr.id = b.property_id
    left join public.qbo_property_export x on x.property_id = b.property_id
    left join public.charge_types ct on ct.property_id is null and ct.code = b.charge_code
   where pr.code <> 'sugarmill'
     and coalesce(x.include_in_export, pr.owning_entity = 'Cypress Developers LLC')
),
numbered as (
  select s.*,
         'SC' || to_char(s.jdate, 'YYMMDD') || case when s.payout_id is null then '' else '-' || upper(right(s.payout_id, 4)) end as journal_no
    from scoped s
),
lines as (
  -- Debit operating checking: net payout (base + fee passed to payer - Stripe fee)
  select grp, journal_no, jdate, qbo_class, 1 as ord, 'Cypress Acct 4464'::text as account_name,
         sum(base_cents + pass_cents - fee_cents)::bigint as debit_cents, 0::bigint as credit_cents,
         'Stripe payout, net deposited (' || count(*) || ' payment' || case when count(*) = 1 then '' else 's' end || ')' as descr
    from numbered group by grp, journal_no, jdate, qbo_class
  union all
  -- Debit Stripe fees
  select grp, journal_no, jdate, qbo_class, 2, 'Bank Service Charges:Credit Card Svc Fees',
         sum(fee_cents)::bigint, 0::bigint,
         'Stripe processing fees' || case when bool_or(fee_estimated) then ' (estimated from fee passed to payer)' else '' end
    from numbered group by grp, journal_no, jdate, qbo_class
  having sum(fee_cents) <> 0
  union all
  -- Credit income / deposit liability by mapped QuickBooks account
  select grp, journal_no, jdate, qbo_class, 3, income_account,
         0::bigint, sum(base_cents)::bigint,
         case income_account when '24800 Tenant Security Deposits Held' then 'Security deposits received online'
                             else 'Online payments: ' || income_account end
    from numbered group by grp, journal_no, jdate, qbo_class, income_account
  union all
  -- Credit processing fees passed to the payer (offsets the Stripe fee expense)
  select grp, journal_no, jdate, qbo_class, 4, 'Rental Income',
         0::bigint, sum(pass_cents)::bigint, 'Processing fees paid by residents'
    from numbered group by grp, journal_no, jdate, qbo_class
  having sum(pass_cents) <> 0
)
select journal_no                                   as "JournalNo",
       to_char(jdate, 'MM/DD/YYYY')                 as "JournalDate",
       account_name                                 as "AccountName",
       case when debit_cents  <> 0 then (debit_cents  / 100.0)::numeric(12,2) end as "Debits",
       case when credit_cents <> 0 then (credit_cents / 100.0)::numeric(12,2) end as "Credits",
       descr                                        as "Description",
       ''::text                                     as "Name",
       qbo_class                                    as "Class"
  from lines
 where debit_cents <> 0 or credit_cents <> 0
 order by jdate, journal_no, qbo_class, ord, account_name;

comment on view public.qbo_deposit_summary is 'QuickBooks Online journal-entry import rows for live, paid Stripe deposits of Cypress Developers LLC properties (111 Sugar Mill Dr excluded). One balanced entry per Stripe payout (or paid day until the payout is known). Read-only; nothing writes to QuickBooks. No tenant names, emails or phones.';
revoke all on public.qbo_deposit_summary from anon, authenticated;
grant select on public.qbo_deposit_summary to authenticated;
