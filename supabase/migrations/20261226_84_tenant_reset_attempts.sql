-- Tenant password-reset rate limits (Dec 26, 2026).
-- submission_attempts.kind only allowed application, maintenance, and staff reset kinds,
-- so tenant-reset inserts were rejected and the hourly limits were not recorded.
alter table public.submission_attempts drop constraint if exists submission_attempts_kind_check;
alter table public.submission_attempts add constraint submission_attempts_kind_check
  check (kind = any (array[
    'application'::text,
    'maintenance'::text,
    'staff_reset_ip'::text,
    'staff_reset_email'::text,
    'tenant_reset_ip'::text,
    'tenant_reset_email'::text
  ]));
