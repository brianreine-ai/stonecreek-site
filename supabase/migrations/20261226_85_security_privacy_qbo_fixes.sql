-- 20261226_85_security_privacy_qbo_fixes.sql
-- Fixes all 6 audit items on stage1 (Dec 26, 2026):
--   1. Staff access: can_view_owner(), QBO balances, monthly income, QBO mapping/export tables -> is_owner() ONLY.
--   2. Finance privacy: revoke finance SELECT on raw stripe_payments and stripe_payments_export;
--      add contact-free projection view stripe_payments_finance (no payer_email or contact fields).
--   3. Preview vs Live Stripe separation: split Vault secret names in get_stripe_secret() with legacy fallback;
--      exclude is_preview rows from QBO exports.
--   4. Atomic webhook idempotency & duplicate/lost payment protection:
--      stripe_payments.attempt_id + refunded_at, stripe_payouts, process_stripe_webhook_event(),
--      apply_stripe_payout_reconciliation(), total-charged refund comparison.
--   5. (Fees updated in create-checkout + payfees.js + UI.)
--   6. QBO export hardening: exact 'Tenant Security Deposits Held' account name, reject unmapped 'other',
--      reconciled payouts only (no estimated fees or unsettled daily grouping), separate refund adjustment lines,
--      block mixed/unmatched payouts, stable unique JournalNo, qbo_export_batches, qbo_export_blockers.

-- ============================================================================
-- 1. STAFF ACCESS: STRICT is_owner() ONLY FOR OWNER FINANCIAL DATA
-- ============================================================================
create or replace function public.can_view_owner()
  returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce(public.is_owner(), false)
$$;
revoke all on function public.can_view_owner() from public, anon;
grant execute on function public.can_view_owner() to authenticated, service_role;

drop policy if exists qbo_bal_read on public.qbo_account_balances;
create policy qbo_bal_read on public.qbo_account_balances
  for select to authenticated
  using ((select public.is_owner()));

drop policy if exists qbo_monthly_read on public.qbo_monthly_income;
create policy qbo_monthly_read on public.qbo_monthly_income
  for select to authenticated
  using ((select public.is_owner()));

drop policy if exists qbo_property_export_read on public.qbo_property_export;
create policy qbo_property_export_read on public.qbo_property_export
  for select to authenticated
  using ((select public.is_owner()));

drop policy if exists qbo_accounts_read on public.qbo_accounts;
create policy qbo_accounts_read on public.qbo_accounts
  for select to authenticated
  using ((select public.is_owner()));

drop policy if exists qbo_classes_read on public.qbo_classes;
create policy qbo_classes_read on public.qbo_classes
  for select to authenticated
  using ((select public.is_owner()));

drop policy if exists qbo_pmap_read on public.qbo_property_map;
create policy qbo_pmap_read on public.qbo_property_map
  for select to authenticated
  using ((select public.is_owner()));

drop policy if exists qbo_runs_read on public.qbo_sync_runs;
create policy qbo_runs_read on public.qbo_sync_runs
  for select to authenticated
  using ((select public.is_owner()));

create or replace view public.qbo_charge_map with (security_invoker = true) as
  select c.code,
         c.name as charge_name,
         c.qbo_account as mapped_to,
         a.qbo_id,
         a.acct_num,
         a.fqn,
         a.account_type,
         (a.qbo_id is not null) as found_in_quickbooks
    from public.charge_types c
    left join public.qbo_accounts a
      on a.active and (a.fqn = c.qbo_account or ((a.acct_num || ' '::text) || a.name) = c.qbo_account)
   where c.property_id is null
     and (select public.is_owner());
revoke all on public.qbo_charge_map from public, anon, authenticated;
grant select on public.qbo_charge_map to authenticated;

-- ============================================================================
-- 2. FINANCE PRIVACY: REMOVE payer_email & CONTACT ACCESS FROM finance ROLE
-- ============================================================================
drop policy if exists stripe_payments_staff_read on public.stripe_payments;
create policy stripe_payments_staff_read on public.stripe_payments
  for select to authenticated
  using ((select public.is_owner()) or (select public.is_staff(array['admin','manager'])));

alter view public.stripe_payments_export set (security_invoker = true);

-- Contact-free operational projection for finance (and admin/manager/owner).
-- Intentionally omits payer_email, phone, email, and emergency contact fields.
-- Definer-owned so finance can read ONLY these projected columns while blocked on raw stripe_payments.
create or replace view public.stripe_payments_finance as
  select p.id,
         p.property_id,
         pr.name as property_name,
         public.unit_label(u.building, u.unit_number) as unit,
         p.lease_id,
         p.application_id,
         p.created_at,
         p.paid_at,
         (p.paid_at at time zone 'America/Chicago')::date as paid_date,
         p.kind,
         p.description,
         p.amount_cents,
         p.amount_refunded_cents,
         p.processing_fee_cents,
         p.stripe_fee_cents,
         p.stripe_net_cents,
         p.payout_id,
         p.payout_arrival_date,
         p.status,
         p.method,
         p.payment_method_choice,
         p.livemode,
         p.initiated_by,
         p.payer_name,
         p.stripe_payment_intent_id,
         p.stripe_charge_id,
         p.stripe_checkout_session_id,
         p.qb_sync_status,
         p.qb_ref,
         p.failure_message,
         p.is_preview
    from public.stripe_payments p
    left join public.properties pr on pr.id = p.property_id
    left join public.leases l on l.id = p.lease_id
    left join public.units u on u.id = l.unit_id
   where ((select public.is_owner()) or (select public.is_staff(array['admin','manager','finance'])));

comment on view public.stripe_payments_finance is 'Contact-free operational Stripe payments view for finance/staff. Omits payer_email and all resident/emergency contact fields.';
revoke all on public.stripe_payments_finance from public, anon, authenticated;
grant select on public.stripe_payments_finance to authenticated;

-- ============================================================================
-- 3. PREVIEW VS LIVE STRIPE VAULT SECRETS
-- ============================================================================
create or replace function public.get_stripe_secret(secret_name text)
  returns text language sql stable security definer set search_path to ''
as $$
  select decrypted_secret from vault.decrypted_secrets
   where name = secret_name
     and name in (
       'stripe_live_secret_key',
       'stripe_test_secret_key',
       'stripe_live_webhook_secret',
       'stripe_test_webhook_secret',
       'stripe_secret_key',
       'stripe_webhook_secret'
     )
   limit 1
$$;
revoke all on function public.get_stripe_secret(text) from public, anon, authenticated;
grant execute on function public.get_stripe_secret(text) to service_role;

-- ============================================================================
-- 4. DETERMINISTIC attempt_id, PAYOUT TRACKING & ATOMIC WEBHOOK RPCs
-- ============================================================================
alter table public.stripe_payments
  add column if not exists attempt_id uuid not null default gen_random_uuid(),
  add column if not exists refunded_at timestamptz;

create unique index if not exists stripe_payments_attempt_id_idx on public.stripe_payments(attempt_id);

create table if not exists public.stripe_payouts (
  payout_id           text primary key check (payout_id ~ '^po_[A-Za-z0-9_]+$'),
  livemode            boolean not null,
  arrival_date        date,
  amount_cents        integer,
  status              text,
  reconciled          boolean not null default false,
  txn_count           integer not null default 0,
  matched_txn_count   integer not null default 0,
  unmatched_txn_count integer not null default 0,
  updated_at          timestamptz not null default now()
);
alter table public.stripe_payouts enable row level security;
revoke all on public.stripe_payouts from public, anon, authenticated;
grant select on public.stripe_payouts to authenticated;
drop policy if exists stripe_payouts_owner_read on public.stripe_payouts;
create policy stripe_payouts_owner_read on public.stripe_payouts
  for select to authenticated
  using ((select public.is_owner()));

-- Atomic webhook event processor: records event in stripe_events + updates stripe_payments + applications
-- in one Postgres transaction. Any error rolls back the entire transaction so Stripe retries on HTTP 500.
create or replace function public.process_stripe_webhook_event(
  p_event_id text,
  p_event_type text,
  p_livemode boolean,
  p_action text,
  p_payment_id uuid default null,
  p_session_id text default null,
  p_expected_amount_cents integer default null,
  p_payment_intent_id text default null,
  p_charge_id text default null,
  p_method text default null,
  p_payer_email text default null,
  p_failure_message text default null,
  p_balance_txn_id text default null,
  p_stripe_fee_cents integer default null,
  p_stripe_net_cents integer default null,
  p_amount_refunded_cents integer default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ev_id text;
  v_row public.stripe_payments%rowtype;
  v_total_charged integer;
  v_new_refunded integer;
  v_new_status text;
begin
  if p_event_id is null or p_event_id = '' or p_event_type is null or p_event_type = '' then
    raise exception 'invalid_event';
  end if;

  insert into public.stripe_events (id, type, livemode)
  values (p_event_id, p_event_type, p_livemode)
  on conflict (id) do nothing
  returning id into v_ev_id;

  if v_ev_id is null then
    return jsonb_build_object('status', 'duplicate');
  end if;

  if p_action = 'record_only' then
    return jsonb_build_object('status', 'ok');
  end if;

  -- Locate and lock the payment row
  if p_payment_id is not null then
    select * into v_row from public.stripe_payments where id = p_payment_id for update;
  end if;
  if v_row.id is null and p_session_id is not null then
    select * into v_row from public.stripe_payments where stripe_checkout_session_id = p_session_id for update;
  end if;
  if v_row.id is null and p_payment_intent_id is not null then
    select * into v_row from public.stripe_payments where stripe_payment_intent_id = p_payment_intent_id for update;
  end if;

  if v_row.id is null then
    return jsonb_build_object('status', 'not_found');
  end if;

  -- Strict mode and preview separation
  if v_row.livemode is distinct from p_livemode then
    raise exception 'mode_mismatch: payment % livemode=% event livemode=%', v_row.id, v_row.livemode, p_livemode;
  end if;
  if p_livemode and v_row.is_preview then
    raise exception 'preview_live_mismatch: payment % is_preview=true in live event', v_row.id;
  end if;

  v_total_charged := v_row.amount_cents + coalesce(v_row.processing_fee_cents, 0);

  -- Checkout session verification
  if p_action in ('mark_paid', 'mark_processing', 'mark_failed', 'mark_expired') then
    if p_session_id is not null and v_row.stripe_checkout_session_id is not null and v_row.stripe_checkout_session_id <> p_session_id then
      if p_action = 'mark_expired' then
        return jsonb_build_object('status', 'ignored_replaced_session', 'payment_id', v_row.id);
      end if;
      if v_row.status in ('succeeded', 'refunded', 'partially_refunded') then
        return jsonb_build_object('status', 'ignored_stale_session', 'payment_id', v_row.id);
      end if;
      raise exception 'session_mismatch: payment % expected % got %', v_row.id, v_row.stripe_checkout_session_id, p_session_id;
    end if;

    if p_expected_amount_cents is not null and p_expected_amount_cents <> v_total_charged then
      raise exception 'amount_mismatch: payment % expected % got %', v_row.id, v_total_charged, p_expected_amount_cents;
    end if;
  end if;

  if p_action = 'mark_paid' then
    -- Never revert terminal refunded / partially_refunded / ACH failed states
    if v_row.status in ('refunded', 'partially_refunded', 'failed') then
      return jsonb_build_object('status', 'ignored_terminal', 'payment_id', v_row.id, 'current_status', v_row.status);
    end if;

    update public.stripe_payments
       set status = 'succeeded',
           paid_at = coalesce(paid_at, now()),
           stripe_payment_intent_id = coalesce(p_payment_intent_id, stripe_payment_intent_id),
           stripe_charge_id = coalesce(p_charge_id, stripe_charge_id),
           method = coalesce(p_method, method),
           last_stripe_event_id = p_event_id,
           failure_message = null,
           payer_email = coalesce(nullif(p_payer_email, ''), payer_email),
           stripe_balance_transaction_id = coalesce(p_balance_txn_id, stripe_balance_transaction_id),
           stripe_fee_cents = coalesce(p_stripe_fee_cents, stripe_fee_cents),
           stripe_net_cents = coalesce(p_stripe_net_cents, stripe_net_cents),
           updated_at = now()
     where id = v_row.id;

    if v_row.kind = 'application_fee' and v_row.application_id is not null then
      update public.applications
         set fee_status = 'paid_online'
       where id = v_row.application_id
         and fee_status = 'unpaid';
    end if;

    return jsonb_build_object('status', 'ok', 'payment_id', v_row.id, 'new_status', 'succeeded');

  elsif p_action = 'mark_processing' then
    if v_row.status <> 'pending' then
      return jsonb_build_object('status', 'ignored_state', 'payment_id', v_row.id, 'current_status', v_row.status);
    end if;

    update public.stripe_payments
       set status = 'processing',
           stripe_payment_intent_id = coalesce(p_payment_intent_id, stripe_payment_intent_id),
           method = coalesce(p_method, method),
           last_stripe_event_id = p_event_id,
           payer_email = coalesce(nullif(p_payer_email, ''), payer_email),
           updated_at = now()
     where id = v_row.id;

    return jsonb_build_object('status', 'ok', 'payment_id', v_row.id, 'new_status', 'processing');

  elsif p_action = 'mark_failed' then
    if v_row.status in ('succeeded', 'refunded', 'partially_refunded', 'failed') then
      return jsonb_build_object('status', 'ignored_terminal', 'payment_id', v_row.id, 'current_status', v_row.status);
    end if;

    update public.stripe_payments
       set status = 'failed',
           stripe_payment_intent_id = coalesce(p_payment_intent_id, stripe_payment_intent_id),
           last_stripe_event_id = p_event_id,
           failure_message = coalesce(nullif(p_failure_message, ''), 'Bank payment failed'),
           updated_at = now()
     where id = v_row.id;

    return jsonb_build_object('status', 'ok', 'payment_id', v_row.id, 'new_status', 'failed');

  elsif p_action = 'mark_expired' then
    if v_row.status <> 'pending' then
      return jsonb_build_object('status', 'ignored_state', 'payment_id', v_row.id, 'current_status', v_row.status);
    end if;

    update public.stripe_payments
       set status = 'expired',
           last_stripe_event_id = p_event_id,
           updated_at = now()
     where id = v_row.id;

    return jsonb_build_object('status', 'ok', 'payment_id', v_row.id, 'new_status', 'expired');

  elsif p_action = 'mark_refunded' then
    if v_row.status not in ('succeeded', 'partially_refunded', 'refunded') then
      return jsonb_build_object('status', 'ignored_state', 'payment_id', v_row.id, 'current_status', v_row.status);
    end if;

    v_new_refunded := greatest(coalesce(v_row.amount_refunded_cents, 0), greatest(coalesce(p_amount_refunded_cents, 0), 0));
    -- Compare refund against TOTAL charged including processing fee (e.g. $75.00 of $77.55 = partially_refunded)
    v_new_status := case when v_new_refunded >= v_total_charged then 'refunded' else 'partially_refunded' end;

    update public.stripe_payments
       set amount_refunded_cents = v_new_refunded,
           status = v_new_status,
           refunded_at = coalesce(refunded_at, now()),
           last_stripe_event_id = p_event_id,
           updated_at = now()
     where id = v_row.id;

    return jsonb_build_object('status', 'ok', 'payment_id', v_row.id, 'new_status', v_new_status, 'total_charged_cents', v_total_charged, 'amount_refunded_cents', v_new_refunded);
  else
    raise exception 'unknown_action: %', p_action;
  end if;
end;
$$;
revoke all on function public.process_stripe_webhook_event(text,text,boolean,text,uuid,text,integer,text,text,text,text,text,text,integer,integer,integer) from public, anon, authenticated;
grant execute on function public.process_stripe_webhook_event(text,text,boolean,text,uuid,text,integer,text,text,text,text,text,text,integer,integer,integer) to service_role;

-- Atomic payout reconciliation RPC
create or replace function public.apply_stripe_payout_reconciliation(
  p_event_id text,
  p_event_type text,
  p_livemode boolean,
  p_payout_id text,
  p_arrival_date date,
  p_payout_amount_cents integer,
  p_payout_status text,
  p_reconciled boolean,
  p_items jsonb
) returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_ev_id text;
  v_item jsonb;
  v_bt_id text;
  v_src text;
  v_fee integer;
  v_net integer;
  v_type text;
  v_total integer := 0;
  v_matched integer := 0;
  v_unmatched integer := 0;
  v_updated integer;
begin
  insert into public.stripe_events (id, type, livemode)
  values (p_event_id, p_event_type, p_livemode)
  on conflict (id) do nothing
  returning id into v_ev_id;

  if v_ev_id is null then
    return jsonb_build_object('status', 'duplicate');
  end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    v_type := coalesce(v_item->>'type', '');
    if v_type not in ('charge', 'payment') then
      continue;
    end if;
    v_total := v_total + 1;
    v_bt_id := nullif(v_item->>'id', '');
    v_src := nullif(v_item->>'source', '');
    v_fee := case when (v_item->>'fee') ~ '^[0-9]+$' then (v_item->>'fee')::integer else null end;
    v_net := case when (v_item->>'net') ~ '^-?[0-9]+$' then (v_item->>'net')::integer else null end;

    update public.stripe_payments
       set payout_id = p_payout_id,
           payout_arrival_date = coalesce(p_arrival_date, payout_arrival_date),
           stripe_balance_transaction_id = coalesce(stripe_balance_transaction_id, v_bt_id),
           stripe_fee_cents = coalesce(stripe_fee_cents, v_fee),
           stripe_net_cents = coalesce(stripe_net_cents, v_net),
           updated_at = now()
     where livemode = p_livemode
       and (
         (v_bt_id is not null and stripe_balance_transaction_id = v_bt_id)
         or (v_src is not null and stripe_charge_id = v_src)
       );
    get diagnostics v_updated = row_count;
    if v_updated > 0 then
      v_matched := v_matched + 1;
    else
      v_unmatched := v_unmatched + 1;
    end if;
  end loop;

  insert into public.stripe_payouts (
    payout_id, livemode, arrival_date, amount_cents, status, reconciled,
    txn_count, matched_txn_count, unmatched_txn_count, updated_at
  ) values (
    p_payout_id, p_livemode, p_arrival_date, p_payout_amount_cents, p_payout_status,
    coalesce(p_reconciled, false), v_total, v_matched, v_unmatched, now()
  )
  on conflict (payout_id) do update
    set arrival_date = coalesce(excluded.arrival_date, stripe_payouts.arrival_date),
        amount_cents = coalesce(excluded.amount_cents, stripe_payouts.amount_cents),
        status = coalesce(excluded.status, stripe_payouts.status),
        reconciled = stripe_payouts.reconciled or excluded.reconciled,
        txn_count = greatest(stripe_payouts.txn_count, excluded.txn_count),
        matched_txn_count = excluded.matched_txn_count,
        unmatched_txn_count = excluded.unmatched_txn_count,
        updated_at = now();

  return jsonb_build_object(
    'status', 'ok',
    'payout_id', p_payout_id,
    'txn_count', v_total,
    'matched', v_matched,
    'unmatched', v_unmatched
  );
end;
$$;
revoke all on function public.apply_stripe_payout_reconciliation(text,text,boolean,text,date,integer,text,boolean,jsonb) from public, anon, authenticated;
grant execute on function public.apply_stripe_payout_reconciliation(text,text,boolean,text,date,integer,text,boolean,jsonb) to service_role;

-- ============================================================================
-- 6. QUICKBOOKS EXPORT HARDENING
-- ============================================================================
-- Exact active Cypress QBO account name (no leading '24800 ')
update public.charge_types
   set qbo_account = 'Tenant Security Deposits Held'
 where code = 'DEPOSIT'
   and property_id is null
   and qbo_account = '24800 Tenant Security Deposits Held';

-- Owner-only export batch log
create table if not exists public.qbo_export_batches (
  id                  uuid primary key default gen_random_uuid(),
  exported_by         uuid not null default auth.uid(),
  exported_at         timestamptz not null default now(),
  payout_count        integer not null check (payout_count > 0),
  line_count          integer not null check (line_count > 0),
  total_debits_cents  bigint not null check (total_debits_cents >= 0),
  total_credits_cents bigint not null check (total_credits_cents >= 0),
  payout_ids          text[] not null,
  journal_nos         text[] not null,
  check (total_debits_cents = total_credits_cents)
);
alter table public.qbo_export_batches enable row level security;
revoke all on public.qbo_export_batches from public, anon, authenticated;
grant select, insert on public.qbo_export_batches to authenticated;
drop policy if exists qbo_export_batches_owner_select on public.qbo_export_batches;
create policy qbo_export_batches_owner_select on public.qbo_export_batches
  for select to authenticated using ((select public.is_owner()));
drop policy if exists qbo_export_batches_owner_insert on public.qbo_export_batches;
create policy qbo_export_batches_owner_insert on public.qbo_export_batches
  for insert to authenticated with check ((select public.is_owner()));

-- Diagnostic view of live payments/payouts blocked from QBO export (owner-only)
create or replace view public.qbo_export_blockers with (security_invoker = true) as
with raw_rows as (
  select p.id as payment_id,
         p.payout_id,
         p.payout_arrival_date,
         p.livemode,
         p.is_preview,
         p.kind,
         p.status,
         p.stripe_fee_cents,
         p.stripe_net_cents,
         coalesce(p.property_id, l.property_id,
                  (select a.property_id from public.applications a where a.id = p.application_id)) as property_id
    from public.stripe_payments p
    left join public.leases l on l.id = p.lease_id
   where p.status in ('succeeded', 'partially_refunded', 'refunded')
     and (select public.is_owner())
),
enriched as (
  select r.*,
         pr.code as property_code,
         coalesce(x.include_in_export, pr.owning_entity = 'Cypress Developers LLC', false) as cypress_included,
         case r.kind
           when 'application_fee' then 'APP_FEE'
           when 'rent' then 'RENT'
           when 'deposit' then 'DEPOSIT'
           else null
         end as charge_code,
         sp.reconciled as payout_reconciled,
         sp.unmatched_txn_count as payout_unmatched
    from raw_rows r
    left join public.properties pr on pr.id = r.property_id
    left join public.qbo_property_export x on x.property_id = r.property_id
    left join public.stripe_payouts sp on sp.payout_id = r.payout_id
),
payout_flags as (
  select payout_id,
         bool_or(is_preview or not livemode) as has_preview_or_test,
         bool_or(not is_preview and livemode) as has_live,
         bool_or(property_code = 'sugarmill' or not cypress_included) as has_non_cypress,
         bool_or(property_code <> 'sugarmill' and cypress_included) as has_cypress,
         bool_or(charge_code is null) as has_unmapped_kind,
         bool_or(stripe_fee_cents is null or stripe_net_cents is null or payout_arrival_date is null) as has_incomplete_settlement,
         bool_or(payout_unmatched is not null and payout_unmatched > 0) as has_unmatched_payout
    from enriched
   where payout_id is not null
   group by payout_id
)
select e.payment_id,
       e.payout_id,
       e.kind,
       e.property_code,
       case
         when e.payout_id is null then 'missing_payout'
         when e.payout_arrival_date is null or e.stripe_fee_cents is null or e.stripe_net_cents is null then 'missing_settlement'
         when pf.has_preview_or_test and pf.has_live then 'mixed_preview_live'
         when pf.has_non_cypress and pf.has_cypress then 'mixed_entity'
         when pf.has_unmatched_payout then 'unmatched_payout_txns'
         when e.charge_code is null or pf.has_unmapped_kind then 'unmapped_kind'
       end as blocker_reason
  from enriched e
  left join payout_flags pf on pf.payout_id = e.payout_id
 where e.livemode = true
   and e.is_preview = false
   and coalesce(e.property_code, '') <> 'sugarmill'
   and e.cypress_included = true
   and (
     e.payout_id is null
     or e.payout_arrival_date is null
     or e.stripe_fee_cents is null
     or e.stripe_net_cents is null
     or (pf.has_preview_or_test and pf.has_live)
     or (pf.has_non_cypress and pf.has_cypress)
     or pf.has_unmatched_payout
     or e.charge_code is null
     or pf.has_unmapped_kind
   );

revoke all on public.qbo_export_blockers from public, anon, authenticated;
grant select on public.qbo_export_blockers to authenticated;

-- Hardened QBO deposit summary view (owner-only, complete reconciled payouts only, exact account names,
-- rejects unmapped 'other', blocks mixed/unmatched payouts, separate refund adjustment lines)
drop view if exists public.qbo_deposit_summary;
create view public.qbo_deposit_summary with (security_invoker = true) as
with all_payout_rows as (
  select p.id,
         p.payout_id,
         p.payout_arrival_date,
         p.livemode,
         p.is_preview,
         p.kind,
         p.status,
         p.amount_cents as base_cents,
         coalesce(p.processing_fee_cents, 0) as pass_cents,
         p.stripe_fee_cents as fee_cents,
         p.stripe_net_cents as net_cents,
         coalesce(p.amount_refunded_cents, 0) as refunded_cents,
         coalesce(p.property_id, l.property_id,
                  (select a.property_id from public.applications a where a.id = p.application_id)) as property_id
    from public.stripe_payments p
    left join public.leases l on l.id = p.lease_id
   where p.payout_id is not null
     and p.status in ('succeeded', 'partially_refunded', 'refunded')
     and (select public.is_owner())
),
checked as (
  select r.*,
         pr.code as property_code,
         coalesce(x.qbo_class, '') as qbo_class,
         coalesce(x.include_in_export, pr.owning_entity = 'Cypress Developers LLC', false) as cypress_included,
         case r.kind
           when 'application_fee' then 'APP_FEE'
           when 'rent' then 'RENT'
           when 'deposit' then 'DEPOSIT'
           else null
         end as charge_code,
         ct.qbo_account as mapped_account,
         sp.unmatched_txn_count as payout_unmatched,
         sp.reconciled as payout_reconciled
    from all_payout_rows r
    left join public.properties pr on pr.id = r.property_id
    left join public.qbo_property_export x on x.property_id = r.property_id
    left join public.charge_types ct
      on ct.property_id is null
     and ct.code = case r.kind when 'application_fee' then 'APP_FEE' when 'rent' then 'RENT' when 'deposit' then 'DEPOSIT' else null end
    left join public.stripe_payouts sp on sp.payout_id = r.payout_id
),
valid_payouts as (
  select payout_id
    from checked
   group by payout_id
  having bool_and(livemode = true)
     and bool_and(is_preview = false)
     and bool_and(property_code is not null and property_code <> 'sugarmill' and cypress_included = true)
     and bool_and(charge_code is not null and nullif(mapped_account, '') is not null)
     and bool_and(payout_arrival_date is not null and fee_cents is not null and net_cents is not null)
     and bool_and(payout_unmatched is null or payout_unmatched = 0)
     and bool_and(payout_reconciled is null or payout_reconciled = true)
),
numbered as (
  select c.*,
         c.payout_arrival_date as jdate,
         'SC-' || to_char(c.payout_arrival_date, 'YYMMDD') || '-' || upper(substr(md5(c.payout_id), 1, 8)) as journal_no
    from checked c
    join valid_payouts vp on vp.payout_id = c.payout_id
),
lines as (
  -- 1. Debit operating checking: net payout before refund adjustments (base + pass-through - actual Stripe fee)
  select payout_id, journal_no, jdate, qbo_class, 1 as ord, 'Cypress Acct 4464'::text as account_name,
         sum(base_cents + pass_cents - fee_cents)::bigint as debit_cents, 0::bigint as credit_cents,
         'Stripe payout ' || payout_id || ', net deposited (' || count(*) || ' payment' || case when count(*) = 1 then '' else 's' end || ')' as descr
    from numbered group by payout_id, journal_no, jdate, qbo_class
  union all
  -- 2. Debit actual Stripe processing fees
  select payout_id, journal_no, jdate, qbo_class, 2, 'Bank Service Charges:Credit Card Svc Fees',
         sum(fee_cents)::bigint, 0::bigint,
         'Stripe processing fees (' || payout_id || ')'
    from numbered group by payout_id, journal_no, jdate, qbo_class
  having sum(fee_cents) <> 0
  union all
  -- 3. Credit income / deposit liability by exact QBO account name
  select payout_id, journal_no, jdate, qbo_class, 3, mapped_account,
         0::bigint, sum(base_cents)::bigint,
         case mapped_account when 'Tenant Security Deposits Held' then 'Security deposits received online'
                             else 'Online payments: ' || mapped_account end
    from numbered group by payout_id, journal_no, jdate, qbo_class, mapped_account
  union all
  -- 4. Credit processing fees passed to residents
  select payout_id, journal_no, jdate, qbo_class, 4, 'Rental Income',
         0::bigint, sum(pass_cents)::bigint, 'Processing fees paid by residents'
    from numbered group by payout_id, journal_no, jdate, qbo_class
  having sum(pass_cents) <> 0
  union all
  -- 5. Separate refund adjustment lines (debit income/deposit liability)
  select payout_id, journal_no, jdate, qbo_class, 5, mapped_account,
         sum(refunded_cents)::bigint, 0::bigint,
         'Refund adjustment: ' || mapped_account || ' (' || payout_id || ')'
    from numbered
   where refunded_cents > 0
   group by payout_id, journal_no, jdate, qbo_class, mapped_account
  union all
  -- 6. Separate refund adjustment offset (credit operating checking)
  select payout_id, journal_no, jdate, qbo_class, 6, 'Cypress Acct 4464',
         0::bigint, sum(refunded_cents)::bigint,
         'Stripe refund adjustment (' || payout_id || ')'
    from numbered
   where refunded_cents > 0
   group by payout_id, journal_no, jdate, qbo_class
)
select payout_id                                    as "PayoutId",
       journal_no                                   as "JournalNo",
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

comment on view public.qbo_deposit_summary is 'Owner-only QuickBooks Online journal-entry import rows for complete, reconciled live Cypress Developers LLC Stripe payouts (excludes preview, test, Sugar Mill, unmapped other, incomplete/estimated, mixed, or unmatched payouts). Refunds emit separate balanced adjustment lines. Read-only.';
revoke all on public.qbo_deposit_summary from public, anon, authenticated;
grant select on public.qbo_deposit_summary to authenticated;
