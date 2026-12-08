-- Stage 3e (Dec 5, 2026): fee/charge model + tenant ledger, ready for Stripe later.
-- Nothing here talks to Stripe or QuickBooks. Amounts are configurable rows, not code.
-- needs_confirmation = true means the amount came from PropertyBoss and Brandie/Brian have not confirmed it.
-- No card, bank or account numbers are ever stored: payments keep only a short reference (check no. or Stripe id).

create table public.charge_types (
  id                 uuid primary key default gen_random_uuid(),
  property_id        uuid references public.properties(id),        -- null = default for every property
  code               text not null check (code ~ '^[A-Z0-9_]{2,30}$'),
  name               text not null check (char_length(name) between 2 and 80),
  kind               text not null check (kind in ('rent','fee','deposit','credit','utility','other')),
  default_amount     numeric(10,2) check (default_amount is null or default_amount >= 0),
  amount_rule        text check (char_length(amount_rule) <= 200),  -- words when the amount is a rule, e.g. "equals move-in rent"
  recurring          boolean not null default false,
  refundable         boolean not null default false,
  taxable            boolean not null default false,
  qb_item_name       text check (char_length(qb_item_name) <= 100),  -- for the QuickBooks tie-in later (read-only for now)
  source             text check (char_length(source) <= 80),
  needs_confirmation boolean not null default true,
  active             boolean not null default true,
  notes              text check (char_length(notes) <= 1000),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create unique index charge_types_code_uq on public.charge_types (coalesce(property_id, '00000000-0000-0000-0000-000000000000'::uuid), code);
create index charge_types_property_idx on public.charge_types(property_id);
create trigger charge_types_updated before update on public.charge_types for each row execute function public.set_updated_at();

insert into public.charge_types (code, name, kind, default_amount, amount_rule, recurring, refundable, source, needs_confirmation, notes) values
 ('RENT',       'Monthly rent',            'rent',    null,   'Lease rent on the lease', true,  false, 'Lease', false, null),
 ('LATE',       'Late fee',                'fee',     50.00,  null,                      false, false, 'Brian, Dec 5, 2026', false, 'Brian confirmed $50 (PropertyBoss lines showed $5). Grace period and timing: see late_fee_rules.'),
 ('NSF',        'Returned payment (NSF)',  'fee',     30.00,  null,                      false, false, 'PropertyBoss', true, null),
 ('PET_DOG',    'Pet fee, dog',            'fee',     300.00, null,                      false, false, 'PropertyBoss', true, 'Confirm: one-time fee or deposit? Per dog.'),
 ('PET_CAT',    'Pet fee, cat',            'fee',     500.00, null,                      false, false, 'PropertyBoss', true, 'Confirm: one-time fee or deposit? Per cat.'),
 ('MOVE_OUT',   'Move-out fee',            'fee',     200.00, null,                      false, false, 'PropertyBoss', true, null),
 ('DEPOSIT',    'Security deposit',        'deposit', null,   'Equals the move-in rent', false, true,  'PropertyBoss', true, null),
 ('APP_FEE',    'Application fee',         'fee',     null,   'Amount not decided',      false, false, null, true, 'Collected in the office until online payments start.'),
 ('CREDIT',     'Credit / concession',     'credit',  null,   'Entered by staff',        false, false, null, false, null),
 ('REPAIR',     'Tenant-caused repair',    'fee',     null,   'Work order cost',         false, false, null, false, 'From a work order marked bill to tenant.');

create table public.late_fee_rules (
  id                 uuid primary key default gen_random_uuid(),
  property_id        uuid not null unique references public.properties(id),
  amount             numeric(10,2) not null check (amount >= 0),
  rent_due_day       smallint not null default 1 check (rent_due_day between 1 and 28),
  grace_days         smallint not null default 5 check (grace_days between 0 and 27),
  daily_amount       numeric(10,2) check (daily_amount is null or daily_amount >= 0),
  max_amount         numeric(10,2) check (max_amount is null or max_amount >= 0),
  min_balance        numeric(10,2) not null default 0.01,       -- only charge when at least this much rent is unpaid
  auto_assess        boolean not null default false,            -- stays false until Stage 3 goes live with Brian's OK
  needs_confirmation boolean not null default true,
  notes              text check (char_length(notes) <= 1000),
  updated_at         timestamptz not null default now()
);
create trigger late_fee_rules_updated before update on public.late_fee_rules for each row execute function public.set_updated_at();
insert into public.late_fee_rules (property_id, amount, rent_due_day, grace_days, needs_confirmation, notes)
select id, 50.00, 1, 5, true, 'Amount $50 confirmed by Brian Dec 5, 2026. Due day 1 and 5-day grace are placeholders until Brandie confirms.'
from public.properties where code = 'stone-creek';

create table public.charges (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id),
  lease_id       uuid not null references public.leases(id),
  charge_type_id uuid not null references public.charge_types(id),
  description    text check (char_length(description) <= 200),
  amount         numeric(10,2) not null check (amount <> 0),     -- negative = credit
  charge_date    date not null default (now() at time zone 'America/Chicago')::date,
  due_date       date,
  period         date,                                          -- first day of the month it covers (rent, late fee)
  source         text not null default 'manual' check (source in ('manual','auto_rent','auto_late','work_order','opening_balance','import_pb')),
  work_order_id  uuid references public.work_orders(id) on delete set null,
  voided_at      timestamptz,
  voided_by      uuid references auth.users(id) on delete set null,
  void_reason    text check (char_length(void_reason) <= 300),
  created_by     uuid references auth.users(id) on delete set null default auth.uid(),
  created_at     timestamptz not null default now()
);
create index charges_lease_idx on public.charges(lease_id, charge_date);
create index charges_property_idx on public.charges(property_id);
create index charges_type_idx on public.charges(charge_type_id);
create index charges_wo_idx on public.charges(work_order_id);
create index charges_created_by_idx on public.charges(created_by);
create index charges_voided_by_idx on public.charges(voided_by);
create unique index charges_one_late_fee_per_period on public.charges(lease_id, period) where source = 'auto_late' and voided_at is null;

create table public.payments (
  id                  uuid primary key default gen_random_uuid(),
  property_id         uuid not null references public.properties(id),
  lease_id            uuid not null references public.leases(id),
  amount              numeric(10,2) not null check (amount > 0),
  received_at         timestamptz not null default now(),
  method              text not null check (method in ('stripe_card','stripe_ach','check','money_order','cash','other')),
  reference           text check (char_length(reference) <= 60),   -- check number, money order number or Stripe id. NEVER card/bank numbers.
  status              text not null default 'succeeded' check (status in ('pending','succeeded','failed','refunded')),
  stripe_payment_intent text check (stripe_payment_intent is null or stripe_payment_intent ~ '^pi_[A-Za-z0-9]+$'),
  qb_sync_status      text not null default 'not_synced' check (qb_sync_status in ('not_synced','synced','error','skip')),
  qb_ref              text check (char_length(qb_ref) <= 60),
  notes               text check (char_length(notes) <= 500),
  created_by          uuid references auth.users(id) on delete set null default auth.uid(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index payments_lease_idx on public.payments(lease_id, received_at);
create index payments_property_idx on public.payments(property_id);
create index payments_created_by_idx on public.payments(created_by);
create unique index payments_stripe_pi_uq on public.payments(stripe_payment_intent) where stripe_payment_intent is not null;
create trigger payments_updated before update on public.payments for each row execute function public.set_updated_at();

-- guards: property must match the lease; no sensitive numbers in free text
create or replace function public.ledger_guard()
returns trigger language plpgsql set search_path = '' as $$
declare txt text;
begin
  select l.property_id into new.property_id from public.leases l where l.id = new.lease_id;
  if new.property_id is null then raise exception 'Unknown lease' using errcode = '23503'; end if;
  if tg_table_name = 'charges' then
    txt := concat_ws(' | ', new.description, new.void_reason);
    if new.voided_at is not null and (tg_op = 'INSERT' or old.voided_at is null) then new.voided_by := auth.uid(); end if;
  else
    txt := concat_ws(' | ', new.reference, new.notes);
  end if;
  if public.looks_sensitive(txt) then
    raise exception 'Sensitive number detected (SSN, card or account-like). Rejected.' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger charges_guard_trg before insert or update on public.charges for each row execute function public.ledger_guard();
create trigger payments_guard_trg before insert or update on public.payments for each row execute function public.ledger_guard();
revoke execute on function public.ledger_guard() from public, anon, authenticated;

create table public.payment_allocations (
  payment_id uuid not null references public.payments(id) on delete cascade,
  charge_id  uuid not null references public.charges(id),
  amount     numeric(10,2) not null check (amount > 0),
  primary key (payment_id, charge_id)
);
create index payment_allocations_charge_idx on public.payment_allocations(charge_id);

-- running balance per lease: opening balance from PropertyBoss is NOT loaded yet (Stage 3 cut-over)
create view public.lease_ledger_balance with (security_invoker = true) as
select l.id as lease_id, l.property_id,
       coalesce((select sum(c.amount) from public.charges c where c.lease_id = l.id and c.voided_at is null), 0) as charges_total,
       coalesce((select sum(p.amount) from public.payments p where p.lease_id = l.id and p.status = 'succeeded'), 0) as payments_total,
       coalesce((select sum(c.amount) from public.charges c where c.lease_id = l.id and c.voided_at is null), 0)
     - coalesce((select sum(p.amount) from public.payments p where p.lease_id = l.id and p.status = 'succeeded'), 0) as balance
from public.leases l;

-- What a late-fee run WOULD charge for a month. Read-only preview; it inserts nothing.
create or replace function public.late_fee_preview(p_property uuid, p_period date)
returns table (lease_id uuid, unit text, rent_due numeric, paid_in_grace numeric, unpaid numeric, late_fee numeric)
language sql stable security invoker set search_path = '' as $$
  with r as (select * from public.late_fee_rules where property_id = p_property),
  per as (select date_trunc('month', p_period)::date as m)
  select l.id, public.unit_label(u.building, u.unit_number),
         coalesce(rc.amt, 0),
         coalesce(py.amt, 0),
         coalesce(rc.amt, 0) - coalesce(py.amt, 0),
         least(r.amount, coalesce(r.max_amount, r.amount))
  from public.leases l join public.units u on u.id = l.unit_id cross join r cross join per
  left join lateral (select sum(c.amount) amt from public.charges c join public.charge_types t on t.id = c.charge_type_id
                     where c.lease_id = l.id and t.code = 'RENT' and c.period = per.m and c.voided_at is null) rc on true
  left join lateral (select sum(p.amount) amt from public.payments p
                     where p.lease_id = l.id and p.status = 'succeeded'
                       and (p.received_at at time zone 'America/Chicago')::date <= per.m + (r.rent_due_day - 1 + r.grace_days)) py on true
  where l.property_id = p_property and l.is_current and public.is_staff(array['admin','manager','finance'])
    and coalesce(rc.amt, 0) - coalesce(py.amt, 0) >= r.min_balance
    and not exists (select 1 from public.charges c where c.lease_id = l.id and c.period = per.m and c.source = 'auto_late' and c.voided_at is null)
$$;
revoke execute on function public.late_fee_preview(uuid, date) from public, anon;
grant execute on function public.late_fee_preview(uuid, date) to authenticated;

-- RLS: finance/admin/manager read; admin + finance write; nothing is ever deleted (void instead)
alter table public.charge_types enable row level security;
alter table public.late_fee_rules enable row level security;
alter table public.charges enable row level security;
alter table public.payments enable row level security;
alter table public.payment_allocations enable row level security;

create policy charge_types_read on public.charge_types for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy charge_types_write on public.charge_types for update to authenticated using ((select public.is_staff(array['admin','finance']))) with check ((select public.is_staff(array['admin','finance'])));
create policy charge_types_insert on public.charge_types for insert to authenticated with check ((select public.is_staff(array['admin','finance'])));
create policy late_fee_rules_read on public.late_fee_rules for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy late_fee_rules_write on public.late_fee_rules for update to authenticated using ((select public.is_staff(array['admin']))) with check ((select public.is_staff(array['admin'])));
create policy charges_read on public.charges for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy charges_insert on public.charges for insert to authenticated with check ((select public.is_staff(array['admin','finance'])));
create policy charges_update on public.charges for update to authenticated using ((select public.is_staff(array['admin','finance']))) with check ((select public.is_staff(array['admin','finance'])));
create policy payments_read on public.payments for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy payments_insert on public.payments for insert to authenticated with check ((select public.is_staff(array['admin','finance'])));
create policy payments_update on public.payments for update to authenticated using ((select public.is_staff(array['admin','finance']))) with check ((select public.is_staff(array['admin','finance'])));
create policy payment_allocations_read on public.payment_allocations for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy payment_allocations_insert on public.payment_allocations for insert to authenticated with check ((select public.is_staff(array['admin','finance'])));

revoke all on public.charge_types, public.late_fee_rules, public.charges, public.payments, public.payment_allocations, public.lease_ledger_balance from anon, authenticated;
grant select on public.charge_types, public.late_fee_rules, public.charges, public.payments, public.payment_allocations, public.lease_ledger_balance to authenticated;
grant insert (property_id, code, name, kind, default_amount, amount_rule, recurring, refundable, taxable, qb_item_name, source, needs_confirmation, active, notes) on public.charge_types to authenticated;
grant update (name, kind, default_amount, amount_rule, recurring, refundable, taxable, qb_item_name, source, needs_confirmation, active, notes) on public.charge_types to authenticated;
grant update (amount, rent_due_day, grace_days, daily_amount, max_amount, min_balance, needs_confirmation, notes) on public.late_fee_rules to authenticated;  -- auto_assess: SQL only, with Brian's OK
grant insert (lease_id, charge_type_id, description, amount, charge_date, due_date, period, source, work_order_id) on public.charges to authenticated;
grant update (voided_at, void_reason, description) on public.charges to authenticated;
grant insert (lease_id, amount, received_at, method, reference, status, notes) on public.payments to authenticated;  -- Stripe columns: server only
grant update (status, notes, reference) on public.payments to authenticated;
grant insert (payment_id, charge_id, amount) on public.payment_allocations to authenticated;
