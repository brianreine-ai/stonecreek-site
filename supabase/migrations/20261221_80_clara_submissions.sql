-- 80: Clara AI staff portal submissions (Dec 21, 2026).
-- Additive and safe for live: standalone table + RLS + service-role-only Vault helpers.
-- Nothing here writes to QuickBooks or modifies existing tables/RLS.

create table if not exists public.clara_submissions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users(id),
  user_email text,
  user_role text not null check (length(user_role) between 1 and 40),
  category text not null check (length(category) between 1 and 80),
  message text not null check (length(message) between 1 and 4000),
  page_url text check (page_url is null or length(page_url) <= 1000),
  status text not null default 'received' check (status in ('received', 'in_progress', 'done', 'escalated')),
  webhook_sent boolean not null default false
);

create index if not exists clara_submissions_user_created_idx
  on public.clara_submissions (user_id, created_at desc);
create index if not exists clara_submissions_created_idx
  on public.clara_submissions (created_at desc);

alter table public.clara_submissions enable row level security;
revoke all on public.clara_submissions from anon, authenticated;
grant select, insert on public.clara_submissions to authenticated;
grant all on public.clara_submissions to service_role;

-- Staff eligible to use /staff/clara/: owner, admin, manager, finance, staff_owner_view.
create or replace function public.can_use_clara() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.is_owner(), false)
      or exists (
        select 1 from public.staff_roles s
        where s.user_id = auth.uid()
          and s.role in ('admin', 'manager', 'finance', 'staff_owner_view')
      )
$$;
revoke all on function public.can_use_clara() from public, anon;
grant execute on function public.can_use_clara() to authenticated, service_role;

-- Admin / owner read-all helper for clara_submissions.
create or replace function public.is_clara_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.is_owner(), false)
      or exists (
        select 1 from public.staff_roles s
        where s.user_id = auth.uid()
          and s.role in ('admin', 'staff_owner_view')
      )
$$;
revoke all on function public.is_clara_admin() from public, anon;
grant execute on function public.is_clara_admin() to authenticated, service_role;

drop policy if exists clara_submissions_select on public.clara_submissions;
create policy clara_submissions_select on public.clara_submissions
  for select to authenticated
  using (
    (select public.is_clara_admin())
    or (user_id = (select auth.uid()) and (select public.can_use_clara()))
  );

drop policy if exists clara_submissions_insert on public.clara_submissions;
create policy clara_submissions_insert on public.clara_submissions
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select public.can_use_clara())
  );

-- Optional Vault fallbacks for Edge Function secrets (service role only).
create or replace function public.get_clara_webhook_secret() returns text
language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'clara_webhook_secret' limit 1
$$;
revoke all on function public.get_clara_webhook_secret() from public, anon, authenticated;
grant execute on function public.get_clara_webhook_secret() to service_role;

create or replace function public.get_clara_xai_api_key() returns text
language sql security definer set search_path = '' as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'clara_xai_api_key' limit 1
$$;
revoke all on function public.get_clara_xai_api_key() from public, anon, authenticated;
grant execute on function public.get_clara_xai_api_key() to service_role;
