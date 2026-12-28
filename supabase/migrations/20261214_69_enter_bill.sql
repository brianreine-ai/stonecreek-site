-- 69: Enter bill (preview staff site), Dec 14, 2026. Additive and safe for live: new tables, one private bucket,
-- new functions; nothing existing is changed. Nothing here posts to QuickBooks.
-- Staff (owner, admin, manager, staff_owner_view) submit bills through the submit-bill Edge Function (service role).
-- A submitter reads only their own rows; the full list is Brian only (public.is_owner(): his exact user ID + brian@ email).

create table if not exists public.bills_submitted (
  id uuid primary key default gen_random_uuid(),
  bill_no bigint generated always as identity,
  vendor text not null check (length(vendor) between 1 and 200),
  amount numeric(12,2) not null check (amount > 0 and amount < 100000000),
  bill_date date not null,
  due_date date,
  expense_account text check (expense_account is null or length(expense_account) <= 200),
  property text not null check (property in ('stone_creek','ost')),
  invoice_number text check (invoice_number is null or length(invoice_number) <= 100),
  memo text check (memo is null or length(memo) <= 2000),
  attachment_path text check (attachment_path is null or length(attachment_path) <= 400),
  attachment_name text check (attachment_name is null or length(attachment_name) <= 200),
  attachment_link text check (attachment_link is null or (length(attachment_link) <= 1000 and attachment_link ~* '^https?://')),
  submitted_by uuid not null references auth.users(id),
  submitted_by_email text,
  submitted_by_name text,
  submitted_by_role text,
  status text not null default 'sent_for_approval' check (status in ('sent_for_approval','approved','rejected','entered_in_quickbooks')),
  delivery_status text not null default 'pending' check (delivery_status in ('pending','sent','failed')),
  delivery_attempts integer not null default 0,
  delivery_http_status integer,
  delivery_error text,
  delivered_at timestamptz,
  is_preview boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists bills_submitted_by_idx on public.bills_submitted (submitted_by, created_at desc);
alter table public.bills_submitted enable row level security;
revoke all on public.bills_submitted from anon, authenticated;
grant select on public.bills_submitted to authenticated;
grant all on public.bills_submitted to service_role;

-- Who may submit a bill: the owner, or a stored role of admin, manager or staff_owner_view.
create or replace function public.can_submit_bill() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.is_owner(), false)
      or exists (select 1 from public.staff_roles s where s.user_id = auth.uid() and s.role in ('admin','manager','staff_owner_view'))
$$;
revoke all on function public.can_submit_bill() from public, anon;
grant execute on function public.can_submit_bill() to authenticated, service_role;

drop policy if exists bills_read on public.bills_submitted;
create policy bills_read on public.bills_submitted for select to authenticated
  using ((select public.is_owner()) or (submitted_by = (select auth.uid()) and (select public.can_submit_bill())));
-- No insert/update/delete policies: only the submit-bill Edge Function (service role) writes rows.

-- Delivery switch. enabled stays false until Chief confirms the signing secret is registered.
create table if not exists public.bill_webhook_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
insert into public.bill_webhook_settings (id, enabled) values (true, false) on conflict (id) do nothing;
alter table public.bill_webhook_settings enable row level security;
revoke all on public.bill_webhook_settings from anon, authenticated;
grant all on public.bill_webhook_settings to service_role;

-- Signing secret for the bill webhook, read from Vault by the Edge Function only (service role).
create or replace function public.get_bill_webhook_secret() returns text language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'bill_webhook_secret' limit 1
$$;
revoke all on function public.get_bill_webhook_secret() from public, anon, authenticated;
grant execute on function public.get_bill_webhook_secret() to service_role;

-- Private bucket for bill attachments (PDF or photo, up to 25 MB).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bill-files','bill-files', false, 26214400, array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

-- Upload only into your own folder (<uid>/...), only if you may submit bills.
drop policy if exists billfiles_insert on storage.objects;
create policy billfiles_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'bill-files' and (select public.can_submit_bill()) and (storage.foldername(name))[1] = (select auth.uid())::text);
-- Read: Brian sees all; a submitter sees only files in their own folder.
drop policy if exists billfiles_read on storage.objects;
create policy billfiles_read on storage.objects for select to authenticated
  using (bucket_id = 'bill-files' and ((select public.is_owner()) or ((storage.foldername(name))[1] = (select auth.uid())::text and (select public.can_submit_bill()))));
-- A submitter may remove their own upload only while no submitted bill uses it.
drop policy if exists billfiles_delete on storage.objects;
create policy billfiles_delete on storage.objects for delete to authenticated
  using (bucket_id = 'bill-files' and (storage.foldername(name))[1] = (select auth.uid())::text
         and not exists (select 1 from public.bills_submitted b where b.attachment_path = storage.objects.name));
