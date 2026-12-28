-- Stage 3f (Dec 8, 2026): Stripe payments, TEST MODE ONLY for now.
-- * stripe_payments = one row per Checkout attempt/payment (application fees, rent, deposits). Written ONLY by the Edge Functions
--   (create-checkout, stripe-webhook) with the service role. Nobody writes it from the browser.
-- * RLS: staff (admin, manager, finance) read all; a tenant reads only rows tied to their own login or resident.
-- * No card or bank numbers are ever stored (Stripe keeps them). Only Stripe ids, amounts, status and the payer's name/email.
-- * Built so it can be exported to QuickBooks later: see view stripe_payments_export. QuickBooks stays read-only for us.
-- * The existing ledger table public.payments is NOT written by this stage. Posting Stripe money to the ledger waits for the
--   Stage 3 cut-over (opening balances not loaded yet), so test payments can never change a lease balance.

create table public.stripe_payments (
  id                         uuid primary key default gen_random_uuid(),
  property_id                uuid references public.properties(id),
  kind                       text not null check (kind in ('application_fee','rent','deposit','other')),
  description                text check (char_length(description) <= 200),
  amount_cents               integer not null check (amount_cents > 0 and amount_cents <= 5000000),
  currency                   text not null default 'usd' check (currency = 'usd'),
  status                     text not null default 'pending'
                               check (status in ('pending','processing','succeeded','failed','expired','refunded','partially_refunded')),
  method                     text check (method in ('card','us_bank_account')),
  livemode                   boolean not null default false,
  initiated_by               text not null check (initiated_by in ('applicant','tenant','staff')),
  application_id             uuid references public.applications(id) on delete set null,
  lease_id                   uuid references public.leases(id) on delete set null,
  resident_id                uuid references public.residents(id) on delete set null,
  payer_user_id              uuid references auth.users(id) on delete set null,
  payer_name                 text check (char_length(payer_name) <= 120),
  payer_email                text check (char_length(payer_email) <= 200),
  created_by                 uuid references auth.users(id) on delete set null,     -- staff user who made the link, if staff-initiated
  stripe_checkout_session_id text unique,
  stripe_payment_intent_id   text check (stripe_payment_intent_id is null or stripe_payment_intent_id ~ '^pi_[A-Za-z0-9_]+$'),
  stripe_charge_id           text,
  last_stripe_event_id       text,
  amount_refunded_cents      integer not null default 0 check (amount_refunded_cents >= 0),
  paid_at                    timestamptz,
  failure_message            text check (char_length(failure_message) <= 300),
  qb_sync_status             text not null default 'not_synced' check (qb_sync_status in ('not_synced','synced','error','skip')),
  qb_ref                     text check (char_length(qb_ref) <= 60),
  ledger_payment_id          uuid references public.payments(id) on delete set null, -- filled at the Stage 3 cut-over, not before
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),
  constraint stripe_payments_target check (
    (kind = 'application_fee' and application_id is not null) or (kind <> 'application_fee' and lease_id is not null))
);
create unique index stripe_payments_pi_uq on public.stripe_payments(stripe_payment_intent_id) where stripe_payment_intent_id is not null;
create index stripe_payments_application_idx on public.stripe_payments(application_id);
create index stripe_payments_lease_idx on public.stripe_payments(lease_id, created_at);
create index stripe_payments_resident_idx on public.stripe_payments(resident_id);
create index stripe_payments_payer_user_idx on public.stripe_payments(payer_user_id);
create index stripe_payments_created_by_idx on public.stripe_payments(created_by);
create index stripe_payments_property_idx on public.stripe_payments(property_id);
create index stripe_payments_ledger_idx on public.stripe_payments(ledger_payment_id);
create index stripe_payments_created_idx on public.stripe_payments(created_at desc);
create trigger stripe_payments_updated before update on public.stripe_payments for each row execute function public.set_updated_at();

-- processed webhook events (idempotency + audit). Service role only.
create table public.stripe_events (
  id          text primary key,
  type        text not null,
  livemode    boolean not null,
  received_at timestamptz not null default now()
);
alter table public.stripe_events enable row level security;
revoke all on public.stripe_events from anon, authenticated;
create policy stripe_events_nobody on public.stripe_events for all to anon, authenticated using (false) with check (false);

alter table public.stripe_payments enable row level security;
create policy stripe_payments_staff_read on public.stripe_payments for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance'])));
create policy stripe_payments_own_read on public.stripe_payments for select to authenticated
  using (payer_user_id = (select auth.uid())
         or resident_id in (select a.resident_id from public.tenant_accounts a where a.user_id = (select auth.uid()) and a.status = 'active'));
revoke all on public.stripe_payments from anon, authenticated;
grant select on public.stripe_payments to authenticated;   -- no insert/update/delete from the browser, ever

-- online application fee: 'paid_online' joins the allowed values
alter table public.applications drop constraint if exists applications_fee_status_check;
alter table public.applications add constraint applications_fee_status_check check (fee_status in ('unpaid','paid_office','waived','paid_online'));

-- Application fee amount. PLACEHOLDER $50.00 for TEST MODE: Brian has not chosen the real amount yet.
update public.charge_types
   set default_amount = 50.00, amount_rule = null, source = 'PLACEHOLDER for Stripe test mode (Dec 8, 2026)', needs_confirmation = true,
       notes = 'PLACEHOLDER $50 so the test flow works. Brian must confirm the real fee before going live. Shown on the apply page (La. R.S. 9:3258.1 notice) and charged by Stripe Checkout.'
 where code = 'APP_FEE' and property_id is null;

-- Public (anon) read of just the application fee, so the apply page can show it in the legal notice. Nothing else is exposed.
create or replace function public.public_app_fee()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('cents', round(t.default_amount * 100)::int, 'confirmed', not t.needs_confirmation)
  from public.charge_types t where t.code = 'APP_FEE' and t.property_id is null and t.active and t.default_amount > 0 limit 1
$$;
revoke execute on function public.public_app_fee() from public;
grant execute on function public.public_app_fee() to anon, authenticated;

-- Stripe secrets live in Supabase Vault (names stripe_secret_key, stripe_webhook_secret). Only the service role can read them.
create or replace function public.get_stripe_secret(secret_name text)
returns text language sql stable security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets
   where name = secret_name and name in ('stripe_secret_key','stripe_webhook_secret') limit 1
$$;
revoke execute on function public.get_stripe_secret(text) from public, anon, authenticated;
grant execute on function public.get_stripe_secret(text) to service_role;

-- QuickBooks-ready export (read it later; nothing here writes to QuickBooks). One row per succeeded or refunded payment.
create view public.stripe_payments_export with (security_invoker = true) as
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
       p.qb_sync_status, p.qb_ref
from public.stripe_payments p
left join public.properties pr on pr.id = p.property_id
left join public.leases l on l.id = p.lease_id
left join public.units u on u.id = l.unit_id
left join public.charge_types t on t.property_id is null and t.code = case p.kind when 'application_fee' then 'APP_FEE' when 'rent' then 'RENT' when 'deposit' then 'DEPOSIT' else 'OTHER' end
where p.status in ('succeeded','refunded','partially_refunded');
revoke all on public.stripe_payments_export from anon, authenticated;
grant select on public.stripe_payments_export to authenticated;
