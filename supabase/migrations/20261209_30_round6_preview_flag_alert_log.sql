-- Round 6 (Dec 9, 2026)
-- 1) alert_log: one row per alert email recipient and send result (sent / failed / skipped), written by the edge functions.
-- 2) is_preview: set server-side from the request Origin (preview site = not stonecreekapartmentsslidell.com) so preview
--    test submissions in the shared database can be hidden from the live staff pages.
create table if not exists public.alert_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null check (kind in ('tour','application','maintenance')),
  ref text,
  to_addr text,
  status text not null check (status in ('sent','failed','skipped')),
  error text,
  is_preview boolean not null default false
);
alter table public.alert_log enable row level security;
drop policy if exists alert_log_staff_read on public.alert_log;
create policy alert_log_staff_read on public.alert_log for select to authenticated
  using (public.staff_role() in ('admin','manager'));
revoke all on public.alert_log from anon;
grant select on public.alert_log to authenticated;

alter table public.tour_requests add column if not exists is_preview boolean not null default false;
alter table public.applications add column if not exists is_preview boolean not null default false;
alter table public.maintenance_requests add column if not exists is_preview boolean not null default false;
do $$ begin
  if to_regclass('public.stripe_payments') is not null then
    alter table public.stripe_payments add column if not exists is_preview boolean not null default false;
  end if;
end $$;
