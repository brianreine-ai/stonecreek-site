-- =====================================================================
-- Stone Creek Apartments, Stage 2a: rent roll (units, residents, leases)
-- Staff-only. No SSN, date of birth, ID, bank or card columns. No phone/email yet.
-- Read: admin, manager, finance. Write: admin only (data loads are done by us in SQL).
-- Resident data is NEVER stored in this public repo: only this schema is.
-- =====================================================================

create table public.data_sources (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  drive_file_id text,
  as_of         date not null,
  notes         text,
  loaded_at     timestamptz not null default now()
);

create table public.units (
  id            uuid primary key default gen_random_uuid(),
  building      text not null,
  unit_number   text not null,
  floor_plan    text,
  sq_ft         integer check (sq_ft is null or sq_ft > 0),      -- as printed on the rent roll (0 = not set in PropertyBoss -> null)
  sq_ft_listing integer check (sq_ft_listing is null or sq_ft_listing > 0), -- from the lease listing, where the rent roll had none
  bedrooms      integer,
  bathrooms     numeric(3,1),
  floor_level   text,
  market_rent   numeric(10,2),
  status        text not null check (status in ('occupied','vacant')),
  notes         text,
  source_id     uuid references public.data_sources(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (building, unit_number)
);

create table public.residents (
  id         uuid primary key default gen_random_uuid(),
  full_name  text not null,
  created_at timestamptz not null default now()
);

create table public.leases (
  id             uuid primary key default gen_random_uuid(),
  unit_id        uuid not null references public.units(id) on delete cascade,
  start_date     date,
  end_date       date,
  lease_rent     numeric(10,2),
  deposit_held   numeric(10,2),
  balance        numeric(10,2),          -- positive = owes, negative = credit, as printed
  balance_as_of  date,
  is_current     boolean not null default true,
  notes          text,
  source_id      uuid references public.data_sources(id),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table public.lease_residents (
  lease_id    uuid not null references public.leases(id) on delete cascade,
  resident_id uuid not null references public.residents(id) on delete cascade,
  role        text not null check (role in ('primary','co_tenant')),
  primary key (lease_id, resident_id)
);

create index leases_unit_id_idx          on public.leases(unit_id);
create index leases_source_id_idx        on public.leases(source_id);
create index units_source_id_idx         on public.units(source_id);
create index lease_residents_resident_idx on public.lease_residents(resident_id);

create trigger units_updated  before update on public.units  for each row execute function public.set_updated_at();
create trigger leases_updated before update on public.leases for each row execute function public.set_updated_at();

-- free-text guard: no SSN-like or card-like numbers in notes
create or replace function public.rentroll_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if public.looks_sensitive(new.notes) then
    raise exception 'notes look like they contain a Social Security or card number; not saved';
  end if;
  return new;
end $$;
create trigger units_guard  before insert or update on public.units  for each row execute function public.rentroll_guard();
create trigger leases_guard before insert or update on public.leases for each row execute function public.rentroll_guard();
revoke execute on function public.rentroll_guard() from public, anon, authenticated;

-- RLS: staff only
alter table public.data_sources   enable row level security;
alter table public.units          enable row level security;
alter table public.residents      enable row level security;
alter table public.leases         enable row level security;
alter table public.lease_residents enable row level security;

create policy data_sources_staff_read on public.data_sources for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance'])));
create policy units_staff_read on public.units for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance'])));
create policy residents_staff_read on public.residents for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance'])));
create policy leases_staff_read on public.leases for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance'])));
create policy lease_residents_staff_read on public.lease_residents for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance'])));

-- no anon access at all; authenticated gets read only (admin writes will come with the edit screens)
revoke all on public.data_sources, public.units, public.residents, public.leases, public.lease_residents from anon;
revoke all on public.data_sources, public.units, public.residents, public.leases, public.lease_residents from authenticated;
grant select on public.data_sources, public.units, public.residents, public.leases, public.lease_residents to authenticated;

-- one flat view for the Rent Roll page; runs with the caller's rights so RLS still applies
create view public.rent_roll with (security_invoker = true) as
select u.id as unit_id, u.building, u.unit_number, u.floor_plan,
       coalesce(u.sq_ft, u.sq_ft_listing) as sq_ft, u.sq_ft as sq_ft_printed,
       u.bedrooms, u.bathrooms, u.floor_level, u.market_rent, u.status,
       l.id as lease_id, l.start_date, l.end_date, l.lease_rent, l.deposit_held, l.balance, l.balance_as_of,
       (select r.full_name from public.lease_residents lr join public.residents r on r.id = lr.resident_id
          where lr.lease_id = l.id and lr.role = 'primary' limit 1) as primary_resident,
       (select string_agg(r.full_name, '; ' order by r.full_name) from public.lease_residents lr join public.residents r on r.id = lr.resident_id
          where lr.lease_id = l.id and lr.role = 'co_tenant') as co_tenant,
       trim(both ' ' from concat_ws(' | ', u.notes, l.notes)) as notes,
       ds.name as source_name, ds.as_of as source_as_of
from public.units u
left join public.leases l on l.unit_id = u.id and l.is_current
left join public.data_sources ds on ds.id = coalesce(l.source_id, u.source_id);
revoke all on public.rent_roll from anon;
revoke all on public.rent_roll from authenticated;
grant select on public.rent_roll to authenticated;

-- ---------- sign-up guard (applied Dec 5, 2026 as migration block_public_signups_guard) ----------
-- Public sign-ups are also closed here in the database: nothing can insert into auth.users unless the
-- session first runs  select set_config('app.allow_auth_user_create','on', true);  (same transaction).
-- The Auth "Allow new users to sign up" switch in the dashboard should ALSO be off (belt and braces).
-- Add a staff login:  begin; select set_config('app.allow_auth_user_create','on',true); <create user>; commit;
-- The dashboard "Add user" button will fail while this trigger exists; drop it first (drop trigger block_public_signups_trg on auth.users) if ever needed, then recreate.
create or replace function public.block_public_signups()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('app.allow_auth_user_create', true), '') <> 'on' then
    raise exception 'Sign-ups are closed. Staff accounts are created by the site administrator.' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke execute on function public.block_public_signups() from public, anon, authenticated;
create trigger block_public_signups_trg before insert on auth.users for each row execute function public.block_public_signups();
