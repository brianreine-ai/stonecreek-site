-- 70: QuickBooks codes for Enter bill (Dec 14, 2026, Brian via Chief). Additive and safe for live.
-- Lookup copies of the Cypress QuickBooks lists (vendors, accounts, classes, terms), loaded from a read-only snapshot
-- by supabase/qbo-codes/import-qbo-codes.py. The lists are NOT in the repo or any static file.
-- Readable only by logins allowed to submit bills (owner, admin, manager, staff_owner_view). Nothing writes to QuickBooks.
-- Named bill_qbo_* because public.qbo_accounts and public.qbo_classes already exist for the accounting pages.

create table if not exists public.bill_qbo_vendors (
  id text primary key,
  name text not null,
  is_top boolean not null default false,
  top_rank integer,
  updated_at timestamptz not null default now()
);
create table if not exists public.bill_qbo_accounts (
  id text primary key,
  name text not null,
  account_type text,
  account_sub_type text,
  acct_num text,
  is_top boolean not null default false,
  top_rank integer,
  updated_at timestamptz not null default now()
);
create table if not exists public.bill_qbo_classes (
  id text primary key,
  name text not null,
  default_for_property text check (default_for_property in ('stone_creek','ost')),
  updated_at timestamptz not null default now()
);
create table if not exists public.bill_qbo_terms (
  id text primary key,
  name text not null,
  updated_at timestamptz not null default now()
);
create index if not exists bill_qbo_vendors_name_idx on public.bill_qbo_vendors (lower(name));
create index if not exists bill_qbo_accounts_name_idx on public.bill_qbo_accounts (lower(name));

do $$ declare t text; begin
  foreach t in array array['bill_qbo_vendors','bill_qbo_accounts','bill_qbo_classes','bill_qbo_terms'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_bill_read', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.can_submit_bill()))', t || '_bill_read', t);
  end loop;
end $$;

-- QuickBooks Id + name stored on each bill (names copied from the lookup tables by the server).
alter table public.bills_submitted
  add column if not exists qbo_vendor_id text,
  add column if not exists qbo_vendor_name text,
  add column if not exists qbo_account_id text,
  add column if not exists qbo_account_name text,
  add column if not exists qbo_class_id text,
  add column if not exists qbo_class_name text,
  add column if not exists qbo_terms_id text,
  add column if not exists qbo_terms_name text;
