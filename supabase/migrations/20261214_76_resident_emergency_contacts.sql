-- Emergency contacts for each lease (PropertyBoss A491 Relationships: "Emergency" and "Nearest Relative").
-- Same access rule as resident_contacts: only staff admin/manager can read (staff_owner_view maps to admin in staff_role()).
-- Finance, maintenance, tenants and anon see nothing. No insert/update/delete for signed-in users; loads run as service role.
create table if not exists public.resident_emergency_contacts (
  id bigint generated always as identity primary key,
  lease_id uuid not null references public.leases(id) on delete cascade,
  resident_id uuid references public.residents(id) on delete set null,
  name text not null,
  relationship text,
  phone text,
  phone_label text,
  alt_phone text,
  alt_phone_label text,
  source_id uuid references public.data_sources(id),
  created_at timestamptz not null default now(),
  unique (lease_id, name)
);
create index if not exists resident_emergency_contacts_lease_idx on public.resident_emergency_contacts (lease_id);
alter table public.resident_emergency_contacts enable row level security;
revoke all on public.resident_emergency_contacts from public, anon, authenticated;
grant select on public.resident_emergency_contacts to authenticated;
grant all on public.resident_emergency_contacts to service_role;
drop policy if exists resident_emergency_contacts_read on public.resident_emergency_contacts;
create policy resident_emergency_contacts_read on public.resident_emergency_contacts
  for select to authenticated
  using ((select public.is_staff(array['admin'::text, 'manager'::text])));
comment on table public.resident_emergency_contacts is 'Emergency contacts per lease from PropertyBoss A491 (12/13/2026). Staff admin/manager read only, same as resident_contacts.';
