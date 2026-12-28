-- Processing fees passed to the payer (Brian, Dec 23, 2026). stage1 / preview.
-- amount_cents stays the BASE amount (rent, deposit, application + admin fees). processing_fee_cents is the fee the payer
-- paid on top, so the QuickBooks export can split rent/deposit from the fee pass-through.
-- payment_method_choice is what the payer picked on our page before Stripe opened (card or us_bank_account).
alter table public.stripe_payments
  add column if not exists processing_fee_cents integer not null default 0 check (processing_fee_cents >= 0),
  add column if not exists payment_method_choice text check (payment_method_choice is null or payment_method_choice in ('card', 'us_bank_account'));
comment on column public.stripe_payments.processing_fee_cents is 'Processing fee passed to the payer, in cents. amount_cents is the base amount without this fee.';
comment on column public.stripe_payments.payment_method_choice is 'Method the payer chose before Stripe Checkout opened: card or us_bank_account.';

-- Export: new columns added at the end (create or replace keeps existing columns in place).
create or replace view public.stripe_payments_export with (security_invoker = true) as
select p.id as payment_id,
       (p.paid_at at time zone 'America/Chicago')::date as paid_date,
       p.paid_at,
       p.livemode,
       p.kind,
       case p.kind when 'application_fee' then 'APP_FEE' when 'rent' then 'RENT' when 'deposit' then 'DEPOSIT' else 'OTHER' end as charge_code,
       t.qb_item_name,
       pr.name as property_name,
       public.unit_label(u.building, u.unit_number) as unit,
       p.payer_name, p.payer_email,
       (p.amount_cents / 100.0)::numeric(10,2) as amount,
       (p.amount_refunded_cents / 100.0)::numeric(10,2) as refunded,
       p.status, p.method,
       p.stripe_payment_intent_id, p.stripe_charge_id, p.stripe_checkout_session_id,
       p.application_id, p.lease_id,
       p.qb_sync_status, p.qb_ref,
       (p.processing_fee_cents / 100.0)::numeric(10,2) as processing_fee,
       ((p.amount_cents + p.processing_fee_cents) / 100.0)::numeric(10,2) as total_charged,
       p.payment_method_choice
from public.stripe_payments p
left join public.properties pr on pr.id = p.property_id
left join public.leases l on l.id = p.lease_id
left join public.units u on u.id = l.unit_id
left join public.charge_types t on t.property_id is null and t.code = case p.kind when 'application_fee' then 'APP_FEE' when 'rent' then 'RENT' when 'deposit' then 'DEPOSIT' else 'OTHER' end
where p.status in ('succeeded','refunded','partially_refunded');
revoke all on public.stripe_payments_export from anon;
