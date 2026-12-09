-- Staff password-reset emails (Dec 9, 2026): allow two more rate-limit kinds in submission_attempts.
-- 'staff_reset_ip' stores a hash of the caller's IP, 'staff_reset_email' stores a hash of the typed address.
alter table public.submission_attempts drop constraint if exists submission_attempts_kind_check;
alter table public.submission_attempts add constraint submission_attempts_kind_check
  check (kind in ('application','maintenance','staff_reset_ip','staff_reset_email'));

-- Used only by the staff-reset Edge Function (service role): is this address a staff login?
create or replace function public.staff_login_exists(p_email text) returns boolean
language sql security definer set search_path = '' stable as $$
  select exists (select 1 from auth.users u join public.staff_roles s on s.user_id = u.id where lower(u.email) = lower(p_email));
$$;
revoke all on function public.staff_login_exists(text) from public, anon, authenticated;
grant execute on function public.staff_login_exists(text) to service_role;
