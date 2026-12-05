-- Stage 3f (Dec 5, 2026): PropertyBoss report snapshots (read-only history), contacts, lease documents.
-- Each row points at its data_sources row (the Drive file + as-of date). Staff only.
-- Contact info (phones) lives ONLY in resident_contacts (admin/manager). No SSN/DOB/bank/card anywhere.

alter table public.data_sources add column if not exists report_code text;
alter table public.data_sources add column if not exists property_id uuid references public.properties(id);
alter table public.data_sources add column if not exists period_start date;
alter table public.data_sources add column if not exists period_end date;
alter table public.data_sources add column if not exists row_count integer;
alter table public.data_sources add column if not exists printed_total numeric(14,2);
create index if not exists data_sources_property_idx on public.data_sources(property_id);

create table public.pb_ar_items (
  id            bigint generated always as identity primary key,
  source_id     uuid not null references public.data_sources(id) on delete cascade,
  property_id   uuid not null references public.properties(id),
  unit_id       uuid references public.units(id) on delete set null,
  txn_date      date,
  txn_name      text not null,
  account_label text,
  account_type  text check (account_type in ('Lease','Prospect')),
  building      text,
  unit_number   text,
  lease_start   date,
  prospect_name text,
  amount_due    numeric(12,2) not null,
  comments      text
);
create index pb_ar_source_idx on public.pb_ar_items(source_id);
create index pb_ar_property_idx on public.pb_ar_items(property_id);
create index pb_ar_unit_idx on public.pb_ar_items(unit_id);

create table public.pb_deposits (
  id             bigint generated always as identity primary key,
  source_id      uuid not null references public.data_sources(id) on delete cascade,
  property_id    uuid not null references public.properties(id),
  section        text not null,          -- EFT Checking / EFT CreditCard / Regular Deposit
  deposit_number text not null,
  date_opened    date,
  date_closed    date,
  total          numeric(12,2) not null,
  comment        text,
  is_cash        boolean not null default false,
  note           text
);
create index pb_deposits_source_idx on public.pb_deposits(source_id);
create index pb_deposits_property_idx on public.pb_deposits(property_id, date_closed);

create table public.pb_receipts_by_charge (
  id                bigint generated always as identity primary key,
  source_id         uuid not null references public.data_sources(id) on delete cascade,
  property_id       uuid not null references public.properties(id),
  community         text,
  txn_name          text not null,
  building          text,
  applied_at_close  numeric(14,2),
  applied_as_of     numeric(14,2),
  note              text
);
create index pb_rbc_source_idx on public.pb_receipts_by_charge(source_id);
create index pb_rbc_property_idx on public.pb_receipts_by_charge(property_id);

create table public.pb_lease_expirations (
  id               bigint generated always as identity primary key,
  source_id        uuid not null references public.data_sources(id) on delete cascade,
  property_id      uuid not null references public.properties(id),
  unit_id          uuid references public.units(id) on delete set null,
  lease_id         uuid references public.leases(id) on delete set null,
  group_month      text,
  building         text,
  unit_number      text,
  lease_start      date,
  lease_end        date,
  planned_move_out date,
  move_out_date    date,
  renewal_date     date,
  lease_rent       numeric(10,2),
  market_rent      numeric(10,2),
  loss_to_lease    numeric(10,2),
  prior_change_date date,
  prior_amount     numeric(10,2),
  note             text
);
create index pb_exp_source_idx on public.pb_lease_expirations(source_id);
create index pb_exp_property_idx on public.pb_lease_expirations(property_id);
create index pb_exp_unit_idx on public.pb_lease_expirations(unit_id);
create index pb_exp_lease_idx on public.pb_lease_expirations(lease_id);

create table public.pb_vacancies (
  id               bigint generated always as identity primary key,
  source_id        uuid not null references public.data_sources(id) on delete cascade,
  property_id      uuid not null references public.properties(id),
  unit_id          uuid references public.units(id) on delete set null,
  building         text,
  unit_number      text,
  monthly_rate     numeric(10,2),
  ready_status     text,
  available_date   date,
  security_deposit numeric(10,2),
  cleaning_deposit numeric(10,2),
  other_deposit    numeric(10,2),
  note             text
);
create index pb_vac_source_idx on public.pb_vacancies(source_id);
create index pb_vac_property_idx on public.pb_vacancies(property_id);
create index pb_vac_unit_idx on public.pb_vacancies(unit_id);

-- staff-only contact info (manager/admin). Phones only as printed by PropertyBoss.
create table public.resident_contacts (
  id          bigint generated always as identity primary key,
  resident_id uuid not null references public.residents(id) on delete cascade,
  kind        text not null check (kind in ('phone','email')),
  label       text,                 -- w / h / c as printed
  value       text not null check (char_length(value) <= 200),
  source_id   uuid references public.data_sources(id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (resident_id, kind, value)
);
create index resident_contacts_source_idx on public.resident_contacts(source_id);

-- signed lease files (private storage bucket lease-docs)
create table public.lease_documents (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id),
  unit_id      uuid references public.units(id) on delete set null,
  lease_id     uuid references public.leases(id) on delete set null,
  kind         text not null default 'signed_lease' check (kind in ('signed_lease','addendum','move_in_inspection','notice','other')),
  storage_path text not null unique,
  file_name    text not null,
  size_bytes   bigint,
  source_id    uuid references public.data_sources(id) on delete set null,
  uploaded_by  uuid references auth.users(id) on delete set null default auth.uid(),
  uploaded_at  timestamptz not null default now()
);
create index lease_documents_property_idx on public.lease_documents(property_id);
create index lease_documents_unit_idx on public.lease_documents(unit_id);
create index lease_documents_lease_idx on public.lease_documents(lease_id);
create index lease_documents_source_idx on public.lease_documents(source_id);
create index lease_documents_uploaded_by_idx on public.lease_documents(uploaded_by);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lease-docs', 'lease-docs', false, 52428800, array['application/pdf','image/jpeg','image/png'])
on conflict (id) do nothing;
create policy lease_docs_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'lease-docs' and (select public.is_staff(array['admin','manager'])));
create policy lease_docs_staff_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'lease-docs' and (select public.is_staff(array['admin','manager'])));

-- RLS
alter table public.pb_ar_items enable row level security;
alter table public.pb_deposits enable row level security;
alter table public.pb_receipts_by_charge enable row level security;
alter table public.pb_lease_expirations enable row level security;
alter table public.pb_vacancies enable row level security;
alter table public.resident_contacts enable row level security;
alter table public.lease_documents enable row level security;
create policy pb_ar_read on public.pb_ar_items for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy pb_dep_read on public.pb_deposits for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy pb_rbc_read on public.pb_receipts_by_charge for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy pb_exp_read on public.pb_lease_expirations for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy pb_vac_read on public.pb_vacancies for select to authenticated using ((select public.is_staff(array['admin','manager','finance'])));
create policy resident_contacts_read on public.resident_contacts for select to authenticated using ((select public.is_staff(array['admin','manager'])));
create policy lease_documents_read on public.lease_documents for select to authenticated using ((select public.is_staff(array['admin','manager'])));
create policy lease_documents_insert on public.lease_documents for insert to authenticated with check ((select public.is_staff(array['admin','manager'])));
revoke all on public.pb_ar_items, public.pb_deposits, public.pb_receipts_by_charge, public.pb_lease_expirations, public.pb_vacancies,
              public.resident_contacts, public.lease_documents from anon, authenticated;
grant select on public.pb_ar_items, public.pb_deposits, public.pb_receipts_by_charge, public.pb_lease_expirations, public.pb_vacancies,
                public.resident_contacts, public.lease_documents to authenticated;
grant insert (property_id, unit_id, lease_id, kind, storage_path, file_name, size_bytes, source_id) on public.lease_documents to authenticated;
