-- Tenants + Rent collection (Dec 13, 2026). PREVIEW build; new objects only, nothing existing is changed.
-- Tables hold PropertyBoss exports (loaded by supabase/pb-import). Read: admin/manager/finance. No client writes.

create table if not exists public.pb_ledger_items (
  id bigint generated always as identity primary key,
  source_id uuid references public.data_sources(id) on delete set null,
  property_id uuid references public.properties(id),
  unit_id uuid references public.units(id),
  lease_id uuid references public.leases(id),
  unit_text text,                 -- unit as printed in the report
  lease_start date,
  txn_date date not null,
  txn_type text not null check (txn_type in ('charge','payment','credit','late_fee','adjustment','other')),
  charge_code text,               -- RENT, LATE, PET, ...
  description text,
  amount numeric(12,2) not null,  -- signed: charges +, payments/credits -
  balance_after numeric(12,2),
  row_hash text not null unique,
  imported_at timestamptz not null default now(),
  constraint pb_ledger_text_ok check (not (public.looks_sensitive(description) or public.looks_sensitive(unit_text)))
);
create index if not exists pb_ledger_lease_date on public.pb_ledger_items (lease_id, txn_date);
create index if not exists pb_ledger_unit_date on public.pb_ledger_items (unit_id, txn_date);

create table if not exists public.pb_receipts (
  id bigint generated always as identity primary key,
  source_id uuid references public.data_sources(id) on delete set null,
  property_id uuid references public.properties(id),
  unit_id uuid references public.units(id),
  lease_id uuid references public.leases(id),
  unit_text text,
  received_date date not null,
  method text,
  charge_applied text,
  deposit_number text,
  amount numeric(12,2) not null,
  row_hash text not null unique,
  imported_at timestamptz not null default now(),
  constraint pb_receipts_text_ok check (not (public.looks_sensitive(unit_text) or public.looks_sensitive(charge_applied) or public.looks_sensitive(deposit_number)))
);
create index if not exists pb_receipts_lease_date on public.pb_receipts (lease_id, received_date);

create table if not exists public.pb_aging (
  id bigint generated always as identity primary key,
  source_id uuid references public.data_sources(id) on delete set null,
  property_id uuid references public.properties(id),
  unit_id uuid references public.units(id),
  lease_id uuid references public.leases(id),
  unit_text text,
  as_of date not null,
  bucket_current numeric(12,2) not null default 0,
  bucket_30 numeric(12,2) not null default 0,
  bucket_60 numeric(12,2) not null default 0,
  bucket_90 numeric(12,2) not null default 0,
  bucket_90plus numeric(12,2) not null default 0,
  total numeric(12,2) not null,
  former_resident boolean not null default false,
  row_hash text not null unique,
  imported_at timestamptz not null default now()
);
create index if not exists pb_aging_lease_asof on public.pb_aging (lease_id, as_of desc);

create table if not exists public.pb_recurring_charges (
  id bigint generated always as identity primary key,
  source_id uuid references public.data_sources(id) on delete set null,
  property_id uuid references public.properties(id),
  unit_id uuid references public.units(id),
  lease_id uuid references public.leases(id),
  unit_text text,
  charge_name text not null,
  amount numeric(12,2) not null,
  start_date date,
  end_date date,
  as_of date,
  row_hash text not null unique,
  imported_at timestamptz not null default now()
);

create table if not exists public.pb_deposit_detail (
  id bigint generated always as identity primary key,
  source_id uuid references public.data_sources(id) on delete set null,
  property_id uuid references public.properties(id),
  unit_id uuid references public.units(id),
  lease_id uuid references public.leases(id),
  unit_text text,
  kind text not null check (kind in ('security','pet','other')),
  amount numeric(12,2) not null,
  as_of date,
  row_hash text not null unique,
  imported_at timestamptz not null default now()
);

create table if not exists public.pb_settings (
  id bigint generated always as identity primary key,
  source_id uuid references public.data_sources(id) on delete set null,
  property_id uuid references public.properties(id),
  key text not null,
  value text,
  as_of date,
  imported_at timestamptz not null default now(),
  unique (property_id, key, as_of)
);

do $$
declare t text;
begin
  foreach t in array array['pb_ledger_items','pb_receipts','pb_aging','pb_recurring_charges','pb_deposit_detail','pb_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t||'_read', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.is_staff(array[''admin'',''manager'',''finance''])))', t||'_read', t);
  end loop;
end $$;

-- ---------- Tenants: one row per unit (staff only). Phones and emails only for admin/manager. ----------
create or replace function public.tenant_directory(p_property uuid default null)
returns table (
  unit_id uuid, property_id uuid, property_name text, building text, unit_number text, unit text, floor_plan text,
  status text, lease_id uuid, start_date date, end_date date, lease_rent numeric, market_rent numeric,
  deposit_held numeric, balance numeric, balance_as_of date,
  primary_resident text, residents jsonb, phones text, emails text, lease_files int, notes text, gaps text[]
)
language plpgsql stable security definer set search_path = ''
as $f$
declare can_contact boolean;
begin
  if not public.is_staff(array['admin','manager','finance']) then
    raise exception 'staff only' using errcode = '42501';
  end if;
  can_contact := public.is_staff(array['admin','manager']);
  return query
  with base as (
    select u.id uid, u.property_id pid, p.name pname, u.building, u.unit_number, public.unit_label(u.building, u.unit_number) ulabel,
           u.floor_plan, u.status, u.market_rent, l.id lid, l.start_date, l.end_date, l.lease_rent, l.deposit_held, l.balance, l.balance_as_of,
           trim(both ' ' from concat_ws(' | ', u.notes, l.notes)) nts
    from public.units u join public.properties p on p.id = u.property_id
    left join public.leases l on l.unit_id = u.id and l.is_current
    where p_property is null or u.property_id = p_property
  ), res as (
    select b.uid,
      (select r.full_name from public.lease_residents lr join public.residents r on r.id = lr.resident_id where lr.lease_id = b.lid and lr.role = 'primary' limit 1) prim,
      coalesce((select jsonb_agg(jsonb_build_object(
          'name', r.full_name, 'role', lr.role,
          'phones', case when can_contact then coalesce((select jsonb_agg(c.value order by c.id) from public.resident_contacts c where c.resident_id = r.id and c.kind = 'phone'), '[]'::jsonb) else '[]'::jsonb end,
          'emails', case when can_contact then coalesce((select jsonb_agg(c.value order by c.id) from public.resident_contacts c where c.resident_id = r.id and c.kind = 'email'), '[]'::jsonb) else '[]'::jsonb end
        ) order by (lr.role <> 'primary'), r.full_name)
        from public.lease_residents lr join public.residents r on r.id = lr.resident_id where lr.lease_id = b.lid), '[]'::jsonb) rj,
      (select count(*) from public.lease_residents lr join public.resident_contacts c on c.resident_id = lr.resident_id and c.kind = 'phone' where lr.lease_id = b.lid) nph,
      (select count(*) from public.lease_residents lr join public.resident_contacts c on c.resident_id = lr.resident_id and c.kind = 'email' where lr.lease_id = b.lid) nem,
      (select count(*) from public.lease_documents d where d.unit_id = b.uid and d.kind = 'signed_lease') nfile
    from base b
  )
  select b.uid, b.pid, b.pname, b.building, b.unit_number, b.ulabel, b.floor_plan, b.status, b.lid, b.start_date, b.end_date,
         b.lease_rent, b.market_rent, b.deposit_held, b.balance, b.balance_as_of,
         r.prim, r.rj,
         (select string_agg(distinct x, ', ') from jsonb_array_elements(r.rj) e, jsonb_array_elements_text(e->'phones') x),
         (select string_agg(distinct x, ', ') from jsonb_array_elements(r.rj) e, jsonb_array_elements_text(e->'emails') x),
         r.nfile::int, b.nts,
         case when b.status <> 'occupied' or b.lid is null then '{}'::text[] else array_remove(array[
           case when r.prim is null then 'resident name' end,
           case when r.nph = 0 then 'phone' end,
           case when r.nem = 0 then 'email' end,
           case when b.start_date is null or b.end_date is null or b.end_date > date '2099-01-01' then 'lease dates' end,
           case when b.lease_rent is null or b.lease_rent <= 0 then 'rent' end,
           case when b.deposit_held is null or b.deposit_held <= 0 then 'deposit' end,
           case when r.nfile = 0 then 'lease file' end
         ], null) end
  from base b join res r on r.uid = b.uid
  order by (case when b.building ~ '^\d+' then (substring(b.building from '^\d+'))::int else 1000 end), nullif(regexp_replace(b.unit_number, '\D', '', 'g'), '')::int;
end $f$;

-- ---------- Rent collection: one row per occupied unit for a month ----------
-- Without PropertyBoss ledgers: paid/unpaid is estimated from the PropertyBoss balance (basis = 'balance estimate').
-- With ledgers loaded (pb_ledger_items): paid and late fees come from the ledger (basis = 'ledger').
-- p_fee_mode: 'system' = grace days saved in late_fee_rules; 'lease' = fee on day p_lease_fee_day (leases say the 4th).
create or replace function public.rent_collection(p_property uuid, p_month date default null, p_fee_mode text default 'system', p_lease_fee_day int default 4)
returns table (
  unit_id uuid, lease_id uuid, building text, unit_number text, unit text, primary_resident text,
  lease_rent numeric, rent_due numeric, paid numeric, unpaid numeric, balance numeric, balance_as_of date, basis text,
  due_date date, fee_from date, days_late int, late_fee_charged numeric, late_fee_due numeric, fee_amount numeric,
  aging_current numeric, aging_30 numeric, aging_60 numeric, aging_90 numeric, aging_90plus numeric, aging_total numeric, aging_as_of date, aging_source text
)
language plpgsql stable security definer set search_path = ''
as $f$
declare v_m date; v_today date; v_rule record; v_fee_from date; v_due date;
begin
  if not public.is_staff(array['admin','manager','finance']) then
    raise exception 'staff only' using errcode = '42501';
  end if;
  v_today := (now() at time zone 'America/Chicago')::date;
  v_m := date_trunc('month', coalesce(p_month, v_today))::date;
  select * into v_rule from public.late_fee_rules lfr where lfr.property_id = p_property;
  v_due := v_m + (coalesce(v_rule.rent_due_day, 1) - 1);
  v_fee_from := case when p_fee_mode = 'lease' then v_m + (p_lease_fee_day - 1)
                     else v_m + (coalesce(v_rule.rent_due_day, 1) - 1 + coalesce(v_rule.grace_days, 0)) + 1 end;
  return query
  with cur as (
    select u.id uid, l.id lid, u.building, u.unit_number, l.lease_rent, l.balance, l.balance_as_of, l.start_date
    from public.units u join public.leases l on l.unit_id = u.id and l.is_current
    where u.property_id = p_property and u.status = 'occupied'
  ), led as (
    select c.lid,
      exists (select 1 from public.pb_ledger_items x where x.lease_id = c.lid and x.txn_date >= v_m) has_led,
      (select sum(x.amount) from public.pb_ledger_items x where x.lease_id = c.lid and x.txn_type = 'charge' and x.charge_code = 'RENT' and x.txn_date >= v_m and x.txn_date < v_m + interval '1 month') rent_chg,
      (select -sum(x.amount) from public.pb_ledger_items x where x.lease_id = c.lid and x.txn_type = 'payment' and x.txn_date >= v_m and x.txn_date < v_m + interval '1 month') pay_m,
      (select sum(x.amount) from public.pb_ledger_items x where x.lease_id = c.lid and x.txn_type = 'late_fee' and x.txn_date >= v_m and x.txn_date < v_m + interval '1 month') fee_m,
      (select x.balance_after from public.pb_ledger_items x where x.lease_id = c.lid and x.balance_after is not null order by x.txn_date desc, x.id desc limit 1) led_bal,
      (select x.txn_date from public.pb_ledger_items x where x.lease_id = c.lid and x.balance_after is not null order by x.txn_date desc, x.id desc limit 1) led_bal_date
    from cur c
  ), ar as (
    select c.lid, s.as_of ar_as_of,
      sum(a.amount_due) filter (where s.as_of - a.txn_date <= 0) b0,
      sum(a.amount_due) filter (where s.as_of - a.txn_date between 1 and 30) b30,
      sum(a.amount_due) filter (where s.as_of - a.txn_date between 31 and 60) b60,
      sum(a.amount_due) filter (where s.as_of - a.txn_date between 61 and 90) b90,
      sum(a.amount_due) filter (where s.as_of - a.txn_date > 90) b90p,
      sum(a.amount_due) tot
    from cur c join public.pb_ar_items a on a.unit_id = c.uid and a.lease_start = c.start_date
    join public.data_sources s on s.id = a.source_id
    group by c.lid, s.as_of
  ), calc as (
    select c.*, l.has_led,
      coalesce(case when l.has_led then l.rent_chg end, c.lease_rent) rent_due_v,
      case when l.has_led then coalesce(l.led_bal, c.balance) else c.balance end bal_v,
      case when l.has_led and l.led_bal is not null then l.led_bal_date else c.balance_as_of end bal_date_v,
      l.pay_m, l.fee_m
    from cur c join led l on l.lid = c.lid
  )
  select k.uid, k.lid, k.building, k.unit_number, public.unit_label(k.building, k.unit_number),
    (select rr.full_name from public.lease_residents lr join public.residents rr on rr.id = lr.resident_id where lr.lease_id = k.lid and lr.role = 'primary' limit 1),
    k.lease_rent, k.rent_due_v,
    case when k.has_led then coalesce(k.pay_m, 0) else k.rent_due_v - least(greatest(coalesce(k.bal_v, 0), 0), k.rent_due_v) end,
    least(greatest(coalesce(k.bal_v, 0), 0), k.rent_due_v),
    k.bal_v, k.bal_date_v,
    case when k.has_led then 'ledger' else 'balance estimate' end,
    v_due, v_fee_from,
    case when least(greatest(coalesce(k.bal_v, 0), 0), k.rent_due_v) > 0 and v_today > v_due then (v_today - v_due) else 0 end,
    case when k.has_led then coalesce(k.fee_m, 0) else null end,
    case when v_rule.id is not null and least(greatest(coalesce(k.bal_v, 0), 0), k.rent_due_v) >= coalesce(v_rule.min_balance, 0.01) and v_today >= v_fee_from and v_m <= v_today
         then greatest(v_rule.amount - case when k.has_led then coalesce(k.fee_m, 0) else 0 end, 0) else 0 end,
    v_rule.amount,
    coalesce(g.bucket_current, a2.b0), coalesce(g.bucket_30, a2.b30), coalesce(g.bucket_60, a2.b60), coalesce(g.bucket_90, a2.b90), coalesce(g.bucket_90plus, a2.b90p),
    coalesce(g.total, a2.tot), coalesce(g.as_of, a2.ar_as_of),
    case when g.id is not null then 'aged receivables' when a2.lid is not null then 'A578 open items' else null end
  from calc k
  left join lateral (select x.* from public.pb_aging x where x.lease_id = k.lid order by x.as_of desc limit 1) g on true
  left join lateral (select y.* from ar y where y.lid = k.lid order by y.ar_as_of desc limit 1) a2 on true
  order by k.bal_v desc nulls last;
end $f$;

revoke all on function public.tenant_directory(uuid) from public, anon;
revoke all on function public.rent_collection(uuid, date, text, int) from public, anon;
grant execute on function public.tenant_directory(uuid) to authenticated;
grant execute on function public.rent_collection(uuid, date, text, int) to authenticated;
