-- Dec 14, 2026: built-in lease writing + e-signing on the preview (no third-party account).
-- Staff (admin/manager) create a lease draft from the Stone Creek lease form, preview it, then send it for signature.
-- Signing links go ONLY to test addresses (breine+...@mail.grokbot.com or @example.com) until Brian approves live sending.
-- The signer opens /lease-sign/?t=<token>; only the SHA-256 of the token is stored. Every step is logged with time, IP and browser.
-- No SSN, ID, bank or card numbers. Signed PDFs are kept in the private lease-docs bucket and listed on the unit page.

create table if not exists public.lease_drafts (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  unit_id uuid references public.units(id) on delete set null,
  application_id uuid references public.applications(id) on delete set null,
  resident_id uuid references public.residents(id) on delete set null,
  kind text not null default 'new' check (kind in ('new','renewal')),
  unit_label text not null check (char_length(unit_label) between 1 and 60),
  premises text not null check (char_length(premises) between 1 and 120),
  bldg text, unit_no text,
  signer_name text not null check (char_length(signer_name) between 2 and 120),
  signer_email text not null check (signer_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(signer_email) <= 200),
  lease_date date not null default current_date,
  start_date date not null,
  end_date date not null,
  monthly_rent numeric(10,2) not null check (monthly_rent > 0 and monthly_rent <= 100000),
  security_deposit numeric(10,2) not null default 0 check (security_deposit >= 0 and security_deposit <= 100000),
  nonrefundable_deposit numeric(10,2) not null default 200 check (nonrefundable_deposit >= 0 and nonrefundable_deposit <= 100000),
  prorate_amount numeric(10,2) not null default 0 check (prorate_amount >= 0 and prorate_amount <= 100000),
  termination_fee numeric(10,2) not null default 1750 check (termination_fee >= 0 and termination_fee <= 100000),
  occupants jsonb not null default '[]'::jsonb,
  max_occupants integer check (max_occupants between 1 and 20),
  status text not null default 'draft' check (status in ('draft','sent','viewed','signed','declined','canceled')),
  is_test boolean not null default true,
  token_hash text unique,
  token_expires_at timestamptz,
  draft_pdf_path text,
  signed_pdf_path text,
  signed_pdf_sha256 text,
  document_sha256 text,
  signature_kind text check (signature_kind in ('typed','drawn')),
  signature_name text,
  signature_image text,
  sent_at timestamptz, sent_count integer not null default 0,
  viewed_at timestamptz,
  signed_at timestamptz, signer_ip text, signer_user_agent text,
  declined_at timestamptz, decline_reason text,
  countersigned_at timestamptz, countersigned_by uuid references auth.users(id) on delete set null, countersign_name text,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date > start_date)
);
create index if not exists lease_drafts_unit_idx on public.lease_drafts(unit_id);
create index if not exists lease_drafts_status_idx on public.lease_drafts(status);
create index if not exists lease_drafts_created_idx on public.lease_drafts(created_at desc);

create table if not exists public.lease_draft_events (
  id bigint generated always as identity primary key,
  draft_id uuid not null references public.lease_drafts(id) on delete cascade,
  event text not null check (char_length(event) <= 40),
  actor text not null check (actor in ('staff','signer','system')),
  actor_user uuid references auth.users(id) on delete set null,
  at timestamptz not null default now(),
  ip text,
  user_agent text,
  detail text check (char_length(detail) <= 500)
);
create index if not exists lease_draft_events_draft_idx on public.lease_draft_events(draft_id, at);

drop trigger if exists lease_drafts_updated on public.lease_drafts;
create trigger lease_drafts_updated before update on public.lease_drafts for each row execute function public.set_updated_at();

-- audit trail is append-only
create or replace function public.lease_draft_events_no_change() returns trigger language plpgsql set search_path = '' as $$
begin raise exception 'The lease audit trail cannot be changed.'; end $$;
drop trigger if exists lease_draft_events_append_only on public.lease_draft_events;
create trigger lease_draft_events_append_only before update or delete on public.lease_draft_events for each row execute function public.lease_draft_events_no_change();

alter table public.lease_drafts enable row level security;
alter table public.lease_draft_events enable row level security;
drop policy if exists lease_drafts_read on public.lease_drafts;
create policy lease_drafts_read on public.lease_drafts for select to authenticated using ((select public.is_staff(array['admin','manager'])));
drop policy if exists lease_draft_events_read on public.lease_draft_events;
create policy lease_draft_events_read on public.lease_draft_events for select to authenticated using ((select public.is_staff(array['admin','manager'])));
revoke all on public.lease_drafts, public.lease_draft_events from anon, authenticated;
-- staff read everything except the token hash and the raw signature image (the image is inside the signed PDF)
grant select (id, property_id, unit_id, application_id, resident_id, kind, unit_label, premises, bldg, unit_no, signer_name, signer_email,
  lease_date, start_date, end_date, monthly_rent, security_deposit, nonrefundable_deposit, prorate_amount, termination_fee, occupants, max_occupants,
  status, is_test, token_expires_at, draft_pdf_path, signed_pdf_path, signed_pdf_sha256, document_sha256, signature_kind, signature_name,
  sent_at, sent_count, viewed_at, signed_at, signer_ip, signer_user_agent, declined_at, decline_reason, countersigned_at, countersigned_by,
  countersign_name, created_by, created_at, updated_at) on public.lease_drafts to authenticated;
grant select on public.lease_draft_events to authenticated;
