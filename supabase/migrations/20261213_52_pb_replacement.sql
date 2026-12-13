-- PropertyBoss replacement (Dec 13, 2026): every PB report lands here once, by file hash.
--   pb_reports       one row per exported file (code, as-of, audience, checks)
--   pb_report_lines  the report text, with phones, emails and SSN/card-like digit runs masked by the importer
--   pb_report_rows   parsed rows (kind + jsonb), deduped by row_hash
-- Audience: 'staff' = admin/manager/finance (tenant operations); 'owner' = Brian only (is_owner(): exact user id + brian@ email).
-- Accounting kinds are forced to 'owner' by trigger; never gated by the admin role.

create table if not exists public.pb_reports (
  id uuid primary key,
  property_id uuid references public.properties(id),
  code text,
  kind text not null,
  title text,
  file_name text not null,
  sha256 text not null unique,
  as_of date, period_start date, period_end date, printed_on date,
  audience text not null default 'owner' check (audience in ('staff','owner')),
  parser text,
  status text not null check (status in ('parsed','raw','failed')),
  row_count int not null default 0,
  pages int,
  printed jsonb not null default '{}'::jsonb,
  parsed jsonb not null default '{}'::jsonb,
  checks jsonb not null default '[]'::jsonb,
  notes jsonb not null default '[]'::jsonb,
  loaded_at timestamptz not null default now()
);
create index if not exists pb_reports_kind on public.pb_reports (property_id, kind, as_of desc);

create table if not exists public.pb_report_lines (
  report_id uuid not null references public.pb_reports(id) on delete cascade,
  line_no int not null,
  page int,
  text text not null check (not public.looks_sensitive(text) and text !~* '[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'),
  primary key (report_id, line_no)
);

create table if not exists public.pb_report_rows (
  id bigint generated always as identity primary key,
  report_id uuid not null references public.pb_reports(id) on delete cascade,
  row_no int not null,
  kind text not null,
  property_id uuid references public.properties(id),
  unit_id uuid references public.units(id),
  lease_id uuid references public.leases(id) on delete set null,
  unit_key text, unit_text text, resident text,
  txn_date date, amount numeric(14,2),
  data jsonb not null default '{}'::jsonb check (not public.looks_sensitive(data::text) and data::text !~* '[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'),
  row_hash text not null unique
);
create index if not exists pb_report_rows_unit on public.pb_report_rows (unit_id, kind);
create index if not exists pb_report_rows_report on public.pb_report_rows (report_id, row_no);
create index if not exists pb_report_rows_kind on public.pb_report_rows (kind, txn_date);

-- accounting never goes to staff, whatever the importer says
create or replace function public.pb_reports_force_owner() returns trigger language plpgsql set search_path = '' as $f$
begin
  if new.kind in ('gl','trial_balance','bills','vendors','checks','bank_deposits','income_statement','budget','balance_sheet','cash_flow','owner_statement','journal','unknown') then
    new.audience := 'owner';
  end if;
  return new;
end $f$;
drop trigger if exists pb_reports_force_owner on public.pb_reports;
create trigger pb_reports_force_owner before insert or update on public.pb_reports for each row execute function public.pb_reports_force_owner();

create or replace function public.pb_can_read(p_audience text) returns boolean language sql stable security definer set search_path = '' as $f$
  select coalesce(public.is_owner() or (p_audience = 'staff' and public.is_staff(array['admin','manager','finance'])), false)
$f$;
revoke all on function public.pb_can_read(text) from public, anon;
grant execute on function public.pb_can_read(text) to authenticated;

alter table public.pb_reports enable row level security;
alter table public.pb_report_lines enable row level security;
alter table public.pb_report_rows enable row level security;
drop policy if exists pb_reports_read on public.pb_reports;
create policy pb_reports_read on public.pb_reports for select to authenticated using ((select public.pb_can_read(audience)));
drop policy if exists pb_report_lines_read on public.pb_report_lines;
create policy pb_report_lines_read on public.pb_report_lines for select to authenticated
  using (exists (select 1 from public.pb_reports r where r.id = report_id and public.pb_can_read(r.audience)));
drop policy if exists pb_report_rows_read on public.pb_report_rows;
create policy pb_report_rows_read on public.pb_report_rows for select to authenticated
  using (exists (select 1 from public.pb_reports r where r.id = report_id and public.pb_can_read(r.audience)));
-- writes only through the importer (service role / SQL editor); no insert/update/delete policies.
revoke insert, update, delete on public.pb_reports, public.pb_report_lines, public.pb_report_rows from anon, authenticated;

-- latest report per kind (RLS of pb_reports applies to the caller)
create or replace view public.pb_latest_reports with (security_invoker = true) as
  select distinct on (property_id, kind) id, property_id, code, kind, title, file_name, as_of, period_start, period_end, audience, status, row_count, checks, loaded_at
  from public.pb_reports
  order by property_id, kind, as_of desc nulls last, loaded_at desc;

-- owner-only accounting views (rows come from owner-audience reports; RLS hides them from everyone else)
do $$
declare k text;
begin
  foreach k in array array['gl','trial_balance','bills','vendors','checks','bank_deposits','income_statement','budget'] loop
    execute format('create or replace view public.%I with (security_invoker = true) as
      select rr.report_id, rr.row_no, rr.property_id, rr.txn_date, rr.amount, rr.data, r.as_of, r.period_start, r.period_end, r.file_name
      from public.pb_report_rows rr join public.pb_reports r on r.id = rr.report_id
      where rr.kind = %L and r.audience = ''owner''', 'acct_' || k, k);
    execute format('revoke all on public.%I from anon', 'acct_' || k);
  end loop;
end $$;
revoke all on public.pb_latest_reports from anon;

-- ---------- one unit, everything staff need (contacts and lease files only for admin/manager) ----------
create or replace function public.unit_detail(p_unit uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $f$
declare can_contact boolean; v jsonb; v_lease uuid;
begin
  if not public.is_staff(array['admin','manager','finance']) then
    raise exception 'staff only' using errcode = '42501';
  end if;
  can_contact := public.is_staff(array['admin','manager']);
  select l.id into v_lease from public.leases l where l.unit_id = p_unit and l.is_current limit 1;
  select jsonb_build_object(
    'unit', (select jsonb_build_object('id', u.id, 'label', public.unit_label(u.building, u.unit_number), 'building', u.building, 'unit_number', u.unit_number,
               'property', p.name, 'property_id', p.id, 'floor_plan', u.floor_plan, 'sq_ft', u.sq_ft, 'bedrooms', u.bedrooms, 'bathrooms', u.bathrooms,
               'floor_level', u.floor_level, 'market_rent', u.market_rent, 'status', u.status, 'notes', u.notes)
             from public.units u join public.properties p on p.id = u.property_id where u.id = p_unit),
    'can_contact', can_contact,
    'leases', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'start_date', l.start_date, 'end_date', l.end_date, 'lease_rent', l.lease_rent,
               'deposit_held', l.deposit_held, 'balance', l.balance, 'balance_as_of', l.balance_as_of, 'is_current', l.is_current, 'notes', l.notes,
               'residents', coalesce((select jsonb_agg(jsonb_build_object('name', r.full_name, 'role', lr.role,
                    'phones', case when can_contact then coalesce((select jsonb_agg(c.value order by c.id) from public.resident_contacts c where c.resident_id = r.id and c.kind = 'phone'), '[]'::jsonb) else '[]'::jsonb end,
                    'emails', case when can_contact then coalesce((select jsonb_agg(c.value order by c.id) from public.resident_contacts c where c.resident_id = r.id and c.kind = 'email'), '[]'::jsonb) else '[]'::jsonb end)
                  order by (lr.role <> 'primary'), r.full_name)
                  from public.lease_residents lr join public.residents r on r.id = lr.resident_id where lr.lease_id = l.id), '[]'::jsonb))
             order by l.is_current desc, l.start_date desc nulls last) from public.leases l where l.unit_id = p_unit), '[]'::jsonb),
    'documents', case when can_contact then coalesce((select jsonb_agg(jsonb_build_object('kind', d.kind, 'file_name', d.file_name, 'uploaded_at', d.uploaded_at) order by d.uploaded_at desc)
             from public.lease_documents d where d.unit_id = p_unit), '[]'::jsonb) else null end,
    'ledger', coalesce((select jsonb_agg(jsonb_build_object('date', x.txn_date, 'type', x.txn_type, 'code', x.charge_code, 'description', x.description,
               'amount', x.amount, 'balance_after', x.balance_after, 'lease_start', x.lease_start) order by x.txn_date, x.id)
             from public.pb_ledger_items x where x.unit_id = p_unit), '[]'::jsonb),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('date', x.received_date, 'method', x.method, 'applied_to', x.charge_applied,
               'deposit_number', x.deposit_number, 'amount', x.amount) order by x.received_date desc, x.id)
             from public.pb_receipts x where x.unit_id = p_unit), '[]'::jsonb),
    'open_items', coalesce((select jsonb_agg(jsonb_build_object('date', x.txn_date, 'item', x.txn_name, 'account', x.account_label, 'type', x.account_type,
               'lease_start', x.lease_start, 'amount_due', x.amount_due, 'comments', x.comments, 'as_of', s.as_of) order by x.txn_date, x.id)
             from public.pb_ar_items x left join public.data_sources s on s.id = x.source_id
             where x.unit_id = p_unit and x.source_id = (select x2.source_id from public.pb_ar_items x2 left join public.data_sources s2 on s2.id = x2.source_id
                                                         order by s2.as_of desc nulls last limit 1)), '[]'::jsonb),
    'aging', (select to_jsonb(a) - 'row_hash' - 'id' from public.pb_aging a where a.unit_id = p_unit order by a.as_of desc limit 1),
    'recurring', coalesce((select jsonb_agg(jsonb_build_object('charge', x.charge_name, 'amount', x.amount, 'start', x.start_date, 'end', x.end_date, 'as_of', x.as_of) order by x.as_of desc, x.charge_name)
             from public.pb_recurring_charges x where x.unit_id = p_unit and x.as_of = (select max(as_of) from public.pb_recurring_charges y where y.unit_id = p_unit)), '[]'::jsonb),
    'deposits', coalesce((select jsonb_agg(jsonb_build_object('kind', x.kind, 'amount', x.amount, 'as_of', x.as_of) order by x.kind)
             from public.pb_deposit_detail x where x.unit_id = p_unit and x.as_of = (select max(as_of) from public.pb_deposit_detail y where y.unit_id = p_unit)), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('kind', rr.kind, 'code', r.code, 'as_of', r.as_of, 'resident', rr.resident, 'data', rr.data)
               order by r.as_of desc nulls last, rr.kind)
             from public.pb_report_rows rr join public.pb_reports r on r.id = rr.report_id
             where rr.unit_id = p_unit and r.audience = 'staff'
               and rr.kind in ('rent_roll','rent_roll_recurring','lease_listing','expirations','occupancy','vacancy','moves','notices','lease_history','ledger','receipts','deposits','recurring','aging','directory')), '[]'::jsonb)
  ) into v;
  return v;
end $f$;
revoke all on function public.unit_detail(uuid) from public, anon;
grant execute on function public.unit_detail(uuid) to authenticated;
