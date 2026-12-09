-- Stage 3e (Dec 8, 2026): online lease e-signing with SignWell, TEST MODE ONLY.
-- * Staff (admin/manager) start a lease from the staff "Lease signing" page. The send-lease Edge Function
--   builds a clearly marked SAMPLE lease PDF and creates a SignWell document with test_mode = true.
-- * lease_signings is the record. Only Edge Functions (service role) write it; staff can only read.
-- * test_mode is locked to true by a CHECK, so a live (non-test) document cannot be recorded until a
--   later migration changes that on purpose, with Brian's approval.
-- * No SSN, date of birth, ID or bank numbers anywhere. Signed PDFs go in the private lease-docs bucket.
-- * The SignWell API key and webhook id live in Supabase Vault, read only by Edge Functions (service role).

create table public.lease_signings (
  id                 uuid primary key default gen_random_uuid(),
  property_id        uuid not null references public.properties(id),
  application_id     uuid references public.applications(id) on delete set null,
  resident_id        uuid references public.residents(id) on delete set null,
  unit_id            uuid references public.units(id) on delete set null,
  lease_id           uuid references public.leases(id) on delete set null,
  unit_label         text not null check (char_length(unit_label) between 1 and 40),
  signer_name        text not null check (char_length(signer_name) between 2 and 120),
  signer_email       text not null check (signer_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(signer_email) <= 200),
  monthly_rent       numeric(10,2) not null check (monthly_rent > 0 and monthly_rent <= 100000),
  security_deposit   numeric(10,2) not null check (security_deposit >= 0 and security_deposit <= 100000),
  start_date         date not null,
  end_date           date not null,
  delivery           text not null default 'email' check (delivery in ('email','embedded')),
  test_mode          boolean not null default true check (test_mode),
  document_kind      text not null default 'sample_lease' check (document_kind in ('sample_lease')),
  status             text not null default 'creating'
                     check (status in ('creating','sent','viewed','completed','declined','canceled','expired','error')),
  signwell_document_id text unique,
  error_message      text check (char_length(error_message) <= 500),
  sent_at            timestamptz,
  viewed_at          timestamptz,
  signed_at          timestamptz,
  completed_at       timestamptz,
  declined_at        timestamptz,
  signed_pdf_status  text not null default 'none' check (signed_pdf_status in ('none','pending','stored','failed')),
  signed_pdf_path    text,
  signed_pdf_at      timestamptz,
  last_checked_at    timestamptz,
  created_by         uuid references auth.users(id) on delete set null default auth.uid(),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (end_date > start_date)
);
create index lease_signings_property_idx    on public.lease_signings(property_id);
create index lease_signings_application_idx on public.lease_signings(application_id);
create index lease_signings_resident_idx    on public.lease_signings(resident_id);
create index lease_signings_unit_idx        on public.lease_signings(unit_id);
create index lease_signings_lease_idx       on public.lease_signings(lease_id);
create index lease_signings_created_by_idx  on public.lease_signings(created_by);
create index lease_signings_status_idx      on public.lease_signings(status);
create trigger lease_signings_updated before update on public.lease_signings for each row execute function public.set_updated_at();

create table public.lease_signing_events (
  id          bigint generated always as identity primary key,
  signing_id  uuid not null references public.lease_signings(id) on delete cascade,
  event_type  text not null check (char_length(event_type) <= 60),
  event_time  timestamptz not null,
  source      text not null default 'webhook' check (source in ('webhook','status_check','system')),
  signer_email text,
  created_at  timestamptz not null default now(),
  unique (signing_id, event_type, event_time)      -- the same event twice is harmless
);
create index lease_signing_events_signing_idx on public.lease_signing_events(signing_id);

alter table public.lease_signings enable row level security;
alter table public.lease_signing_events enable row level security;
create policy lease_signings_read on public.lease_signings for select to authenticated
  using ((select public.is_staff(array['admin','manager'])));
create policy lease_signing_events_read on public.lease_signing_events for select to authenticated
  using ((select public.is_staff(array['admin','manager'])));
revoke all on public.lease_signings, public.lease_signing_events from anon, authenticated;
grant select on public.lease_signings, public.lease_signing_events to authenticated;

-- Edge Functions read the SignWell secrets from Vault through this function. Service role only.
create or replace function public.get_integration_secret(secret_name text)
returns text language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets
   where name = secret_name and name in ('signwell_api_key','signwell_webhook_id') limit 1
$$;
revoke execute on function public.get_integration_secret(text) from public, anon, authenticated;
grant execute on function public.get_integration_secret(text) to service_role;
