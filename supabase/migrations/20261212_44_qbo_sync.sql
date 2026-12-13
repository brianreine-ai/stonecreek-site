-- Dec 12, 2026: QuickBooks read-only refresh (CData SELECT -> these tables). Nothing here writes to QuickBooks.
-- All QuickBooks figures are BOOK figures, not bank balances.
-- Gating: balances, bank and open bills (A/P) are owner-only via public.is_owner() (Brian's user id + brian@ email), NOT the admin role.
-- Non-financial mapping/metadata (classes, chart of accounts names, run log) is readable by admin/manager/finance like the existing qbo_* tables.

-- 1. run log
create table public.qbo_sync_runs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'ok' check (status in ('ok','error')),
  source text not null default 'CData Connect AI, connection Cypress (QuickBooks Online), SELECT only',
  deposit_lines integer, deposit_latest date, income_rows integer, accounts integer, classes integer,
  open_bills integer, customers_active integer, customers_with_balance integer, invoices_since_2025 integer, payments_since_2025 integer,
  notes text
);
-- 2. QuickBooks classes -> our properties (property_id is a mapping we keep; the sync never overwrites it)
create table public.qbo_classes (
  qbo_id text primary key, name text not null, active boolean not null default true,
  property_id uuid references public.properties(id), note text, synced_at timestamptz not null default now()
);
-- 3. chart of accounts (names only; balances are in qbo_account_private)
create table public.qbo_accounts (
  qbo_id text primary key, acct_num text, name text not null, fqn text, account_type text, account_subtype text,
  classification text, active boolean not null default true, parent_id text, synced_at timestamptz not null default now()
);
-- 4. properties that have NO QuickBooks class: mapped by account-name pattern (ilike) on bill lines
create table public.qbo_property_map (
  id bigint generated always as identity primary key,
  property_id uuid not null references public.properties(id), match_kind text not null default 'account' check (match_kind in ('account')),
  pattern text not null, note text, unique (property_id, pattern)
);
-- 5. owner-only: QuickBooks book balances and open bills (A/P)
create table public.qbo_account_private (
  qbo_id text primary key references public.qbo_accounts(qbo_id) on delete cascade, balance numeric(14,2), synced_at timestamptz not null default now()
);
create table public.qbo_open_bills (
  qbo_id text primary key, doc_number text, vendor text, txn_date date, due_date date,
  total numeric(14,2), balance numeric(14,2), ap_account text, classes text[], accounts text[],
  property_id uuid references public.properties(id), synced_at timestamptz not null default now(), run_id bigint references public.qbo_sync_runs(id)
);

alter table public.qbo_sync_runs enable row level security; alter table public.qbo_classes enable row level security;
alter table public.qbo_accounts enable row level security; alter table public.qbo_property_map enable row level security;
alter table public.qbo_account_private enable row level security; alter table public.qbo_open_bills enable row level security;
revoke all on public.qbo_sync_runs, public.qbo_classes, public.qbo_accounts, public.qbo_property_map, public.qbo_account_private, public.qbo_open_bills from anon, authenticated;
grant select on public.qbo_sync_runs, public.qbo_classes, public.qbo_accounts, public.qbo_property_map, public.qbo_account_private, public.qbo_open_bills to authenticated;
create policy qbo_runs_read on public.qbo_sync_runs for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy qbo_classes_read on public.qbo_classes for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy qbo_accounts_read on public.qbo_accounts for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy qbo_pmap_read on public.qbo_property_map for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy qbo_private_owner on public.qbo_account_private for select to authenticated using ((select public.is_owner()));
create policy qbo_bills_owner on public.qbo_open_bills for select to authenticated using ((select public.is_owner()));

-- 6. bank accounts in the older snapshot table become owner-only (staff keep the other rows)
drop policy qbo_bal_read on public.qbo_account_balances;
create policy qbo_bal_read on public.qbo_account_balances for select to authenticated
  using ((select public.is_owner()) or ((select public.is_staff(array['admin','manager','finance'])) and coalesce(account_type,'') <> 'Bank'));

-- 7. income rows may now come from several classes/properties
alter table public.qbo_monthly_income drop constraint qbo_monthly_income_source_id_month_qbo_account_key;
alter table public.qbo_monthly_income add constraint qbo_monthly_income_src_prop_month_acct_key unique (source_id, property_id, month, qbo_account);

-- 8. site charge type -> QuickBooks account check (does the mapped account exist in the last refresh?)
create view public.qbo_charge_map with (security_invoker = true) as
select c.code, c.name as charge_name, c.qbo_account as mapped_to, a.qbo_id, a.acct_num, a.fqn, a.account_type, (a.qbo_id is not null) as found_in_quickbooks
from public.charge_types c
left join public.qbo_accounts a on a.active and (a.fqn = c.qbo_account or (a.acct_num || ' ' || a.name) = c.qbo_account)
where c.property_id is null;
grant select on public.qbo_charge_map to authenticated;

-- 9. seed mappings (Stone Creek class; the other 4 properties have no class, so account-name patterns)
insert into public.qbo_classes (qbo_id, name, property_id, note)
select '1149244', 'Stonecreek Apartments', p.id, 'Class used on every Stone Creek deposit and bill line' from public.properties p where p.name = 'Stone Creek Apartments';
insert into public.qbo_property_map (property_id, pattern, note)
select p.id, v.pattern, v.note from public.properties p join (values
  ('Stone Creek Apartments', '%Stone Creek%', 'e.g. Taxes: Lot 3 / Lot 8 Stone Creek, Water CoS 1299 Stone'),
  ('Stone Creek Apartments', '%StoneCreek%', 'e.g. Lawn Maintenance: StoneCreek Apts'),
  ('Stone Creek Apartments', '%Joseph%', 'e.g. Pest control 400-18 Joseph'),
  ('Stone Creek Apartments', '%Rent Off%', 'Rental office phone/internet/electric; AT&T 0149 = Stone Creek office (985) 781-0149'),
  ('Stone Creek Apartments', '%Rental Off%', 'Rental office electric (Cleco); confirm with Donna'),
  ('Sugarmill', '%Sugar Mill%', 'Water/sewer City of Slidell 111 Sugar Mill'),
  ('Frank Pichon', '%Frank Pichon%', 'Lawn, pest control, Cleco electric'),
  ('Sawmill Rd', '%Sawmill%', 'Lawn 110 Sawmill Creek, property tax Sawmill 110, Charter SawMill'),
  ('Sawmill Rd', '%Saw Mill%', 'Security monitoring Saw Mill Creek'),
  ('606 Cold Water Creek', '%606 Cold Creek%', 'Lawn maintenance 606 Cold Creek'),
  ('606 Cold Water Creek', '%606 W. Howze%', 'Property insurance 606 W. Howze (address in PropertyBoss A158); confirm same property'),
  ('606 Cold Water Creek', '%606 Howze%', 'Pest control 606 Howze Beach; confirm same property')
) as v(pname, pattern, note) on v.pname = p.name;

-- 10. the refresh itself. Called only by the box runner (qb-sync) with the SELECT results; no login can run it.
create or replace function public.qbo_apply_sync(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_src constant uuid := '5da5a69f-bd7f-4a76-86b5-169cba036a37';   -- data_sources: QuickBooks deposit lines (income)
  v_coa constant uuid := '86e0c594-cad5-40e2-88d9-a812ff109f71';   -- data_sources: QuickBooks chart of accounts balances
  v_run bigint; today date := (now() at time zone 'America/Chicago')::date;
  n_cls int; n_acc int; n_inc int; n_bills int; v_latest date; v_min date;
begin
  insert into public.qbo_sync_runs (started_at, status, notes) values (coalesce((p->'run'->>'started_at')::timestamptz, now()), 'ok', p->'run'->>'notes') returning id into v_run;

  insert into public.qbo_classes (qbo_id, name, active, synced_at)
  select x->>'id', x->>'name', coalesce((x->>'active')::boolean, true), now() from jsonb_array_elements(p->'classes') x
  on conflict (qbo_id) do update set name = excluded.name, active = excluded.active, synced_at = now();
  select count(*) into n_cls from jsonb_array_elements(p->'classes');

  insert into public.qbo_accounts (qbo_id, acct_num, name, fqn, account_type, account_subtype, classification, active, parent_id, synced_at)
  select x->>'id', nullif(x->>'acct_num',''), x->>'name', x->>'fqn', x->>'type', x->>'subtype', x->>'classification', coalesce((x->>'active')::boolean, true), nullif(x->>'parent_id',''), now()
  from jsonb_array_elements(p->'accounts') x
  on conflict (qbo_id) do update set acct_num = excluded.acct_num, name = excluded.name, fqn = excluded.fqn, account_type = excluded.account_type,
    account_subtype = excluded.account_subtype, classification = excluded.classification, active = excluded.active, parent_id = excluded.parent_id, synced_at = now();
  select count(*) into n_acc from jsonb_array_elements(p->'accounts');
  insert into public.qbo_account_private (qbo_id, balance, synced_at)
  select x->>'id', nullif(x->>'balance','')::numeric, now() from jsonb_array_elements(p->'accounts') x
  on conflict (qbo_id) do update set balance = excluded.balance, synced_at = now();

  -- income by month: only classes mapped to a property
  create temp table _inc on commit drop as
  select c.property_id, (x->>'month')::date as month, x->>'account' as acct, string_agg(distinct x->>'class', ', ') as cls,
         sum((x->>'amount')::numeric) as amt, sum((x->>'lines')::int) as ln, sum((x->>'deposits')::int) as dp
  from jsonb_array_elements(p->'income') x join public.qbo_classes c on c.name = x->>'class' and c.property_id is not null
  group by c.property_id, (x->>'month')::date, x->>'account';
  insert into public.qbo_monthly_income (source_id, property_id, month, qbo_account, qbo_class, amount, line_count, deposit_count)
  select v_src, property_id, month, acct, cls, amt, ln, dp from _inc
  on conflict (source_id, property_id, month, qbo_account) do update set qbo_class = excluded.qbo_class, amount = excluded.amount, line_count = excluded.line_count, deposit_count = excluded.deposit_count;
  delete from public.qbo_monthly_income m where m.source_id = v_src and not exists (select 1 from _inc i where i.property_id = m.property_id and i.month = m.month and i.acct = m.qbo_account);
  select count(*) into n_inc from _inc;

  -- open bills (A/P): replaced each run; property from class, else account-name pattern
  delete from public.qbo_open_bills;
  insert into public.qbo_open_bills (qbo_id, doc_number, vendor, txn_date, due_date, total, balance, ap_account, classes, accounts, property_id, synced_at, run_id)
  select b->>'id', b->>'doc', b->>'vendor', nullif(b->>'txn','')::date, nullif(b->>'due','')::date, nullif(b->>'total','')::numeric, nullif(b->>'balance','')::numeric, b->>'ap',
    array(select jsonb_array_elements_text(coalesce(b->'classes','[]'))), array(select jsonb_array_elements_text(coalesce(b->'accounts','[]'))),
    coalesce(
      (select c.property_id from public.qbo_classes c where c.property_id is not null and c.name in (select jsonb_array_elements_text(coalesce(b->'classes','[]'))) limit 1),
      (select m.property_id from public.qbo_property_map m where exists (select 1 from jsonb_array_elements_text(coalesce(b->'accounts','[]')) a where a ilike m.pattern) order by m.id limit 1)),
    now(), v_run
  from jsonb_array_elements(p->'bills') b;
  select count(*) into n_bills from jsonb_array_elements(p->'bills');

  v_latest := nullif(p->'run'->>'deposit_latest','')::date; v_min := nullif(p->'run'->>'deposit_from','')::date;
  update public.data_sources set as_of = today, period_start = v_min, period_end = v_latest, row_count = (select count(*) from public.qbo_monthly_income where source_id = v_src),
    notes = 'READ-ONLY refresh via CData SELECT, run #' || v_run || ' on ' || to_char(now() at time zone 'America/Chicago', 'Mon DD, YYYY HH12:MI AM') || ' CT. QuickBooks BOOK figures, not bank balances. Latest deposit in QuickBooks: ' || coalesce(v_latest::text, 'n/a') || '. Deposit lines from ' || coalesce(v_min::text, 'n/a') || ' for classes mapped to a property (qbo_classes).'
  where id = v_src;
  update public.qbo_account_balances b set balance = a.balance from public.qbo_account_private a where a.qbo_id = b.qbo_account_id and b.balance is not null;
  update public.data_sources set as_of = today where id = v_coa;

  update public.qbo_sync_runs set finished_at = now(), deposit_lines = nullif(p->'run'->>'deposit_lines','')::int, deposit_latest = v_latest, income_rows = n_inc, accounts = n_acc, classes = n_cls,
    open_bills = n_bills, customers_active = nullif(p->'run'->>'customers_active','')::int, customers_with_balance = nullif(p->'run'->>'customers_with_balance','')::int,
    invoices_since_2025 = nullif(p->'run'->>'invoices','')::int, payments_since_2025 = nullif(p->'run'->>'payments','')::int where id = v_run;
  return jsonb_build_object('run', v_run, 'classes', n_cls, 'accounts', n_acc, 'income_rows', n_inc, 'open_bills', n_bills);
end $$;
revoke all on function public.qbo_apply_sync(jsonb) from public, anon, authenticated;
