-- =====================================================================
-- Stone Creek Apartments, Stage 1: applications + maintenance requests
-- APPLIED Dec 5, 2026 to Supabase project stone-creek (dqgvhwyqsyzgwojsnhhd), in two migrations (base + advisor fixes at the end of this file).
-- Target: a NEW dedicated Supabase project on the Pro plan.
--
-- HARD RULES BAKED IN
--  * No Social Security number, date of birth, driver's license / ID number,
--    bank account or card number columns. Ever. A guard trigger also
--    rejects SSN-like or card-like text typed into any free-text field.
--  * Public visitors NEVER touch these tables directly. All inserts come
--    from Edge Functions (service role) after a Turnstile check.
--  * Only signed-in staff with a row in staff_roles can read anything.
--  * Sends nothing. No email, no text. Alerts are a separate decision.
-- =====================================================================

-- ---------- helpers ---------------------------------------------------

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- true when the text looks like an SSN (123-45-6789, 123 45 6789, 9 plain
-- digits) or a payment-card number (13-19 plain digits, or 4-4-4-x / 4-6-5 groups)
create or replace function public.looks_sensitive(txt text)
returns boolean language sql immutable as $$
  select coalesce(
       txt ~ '(^|[^0-9])[0-9]{3}[- ][0-9]{2}[- ][0-9]{4}([^0-9]|$)'
    or txt ~ '(^|[^0-9])[0-9]{9}([^0-9]|$)'
    or txt ~ '(^|[^0-9])[0-9]{13,19}([^0-9]|$)'
    or txt ~ '(^|[^0-9])[0-9]{4}[ -][0-9]{4}[ -][0-9]{4}[ -][0-9]{1,7}([^0-9]|$)'
    or txt ~ '(^|[^0-9])[0-9]{4}[ -][0-9]{6}[ -][0-9]{5}([^0-9]|$)'
  , false)
$$;

-- ---------- staff -----------------------------------------------------
-- Add rows by hand AFTER the person has a Supabase Auth login:
--   insert into public.staff_roles (user_id, role, display_name)
--   values ('<auth user uuid>', 'manager', 'Brandie');

create table public.staff_roles (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  role         text not null check (role in ('admin','manager','finance','maintenance')),
  display_name text not null,
  created_at   timestamptz not null default now()
);
alter table public.staff_roles enable row level security;

create or replace function public.staff_role()
returns text language sql stable security definer set search_path = public as $$
  select role from public.staff_roles where user_id = auth.uid()
$$;

create or replace function public.is_staff(allowed text[])
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.staff_role() = any(allowed), false)
$$;

create policy staff_roles_read_own on public.staff_roles
  for select to authenticated
  using (user_id = auth.uid() or public.is_staff(array['admin']));
create policy staff_roles_admin_write on public.staff_roles
  for all to authenticated
  using (public.is_staff(array['admin']))
  with check (public.is_staff(array['admin']));

-- ---------- applications ----------------------------------------------

create sequence public.application_no_seq start 1001;

create table public.applications (
  id               uuid primary key default gen_random_uuid(),
  application_no   bigint not null unique default nextval('public.application_no_seq'),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  status           text not null default 'new'
                   check (status in ('new','in_review','screening','approved','denied','withdrawn','leased')),

  -- what they want
  unit_type_pref   text check (unit_type_pref in ('Evangeline','Feliciana','Vermillion','Acadianne','No preference')),
  move_in_date     date,

  -- applicant (NO date of birth, NO SSN, NO ID number)
  full_name        text not null check (char_length(full_name) between 2 and 120),
  email            text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 200),
  phone            text not null check (char_length(phone) between 7 and 30),

  -- residence
  current_address  text not null check (char_length(current_address) between 5 and 300),
  current_rent     numeric(10,2) check (current_rent is null or current_rent between 0 and 100000),
  move_in_current  text check (char_length(move_in_current) <= 40),   -- "March 2024"
  current_landlord text check (char_length(current_landlord) <= 120),
  landlord_phone   text check (char_length(landlord_phone) <= 30),
  reason_leaving   text check (char_length(reason_leaving) <= 500),

  -- employment and income (amounts only; no pay stubs, no account numbers)
  employer         text check (char_length(employer) <= 120),
  job_title        text check (char_length(job_title) <= 120),
  employer_phone   text check (char_length(employer_phone) <= 30),
  employed_since   text check (char_length(employed_since) <= 40),
  monthly_income   numeric(10,2) check (monthly_income is null or monthly_income between 0 and 1000000),
  other_income     numeric(10,2) check (other_income   is null or other_income   between 0 and 1000000),
  other_income_src text check (char_length(other_income_src) <= 200),

  -- household lists, small and bounded (validated again in the Edge Function)
  occupants        jsonb not null default '[]'::jsonb check (jsonb_typeof(occupants) = 'array' and jsonb_array_length(occupants) <= 8),
  pets             jsonb not null default '[]'::jsonb check (jsonb_typeof(pets)      = 'array' and jsonb_array_length(pets)      <= 4),
  vehicles         jsonb not null default '[]'::jsonb check (jsonb_typeof(vehicles)   = 'array' and jsonb_array_length(vehicles)   <= 4),
  refs             jsonb not null default '[]'::jsonb check (jsonb_typeof(refs)       = 'array' and jsonb_array_length(refs)       <= 3),

  comments         text check (char_length(comments) <= 1500),

  -- consent captured at submit time
  consent_at       timestamptz not null,
  consent_version  text not null,

  -- screening: the applicant verifies identity and pays on the vendor's own page
  screening_status text not null default 'not_sent' check (screening_status in ('not_sent','invited','completed','not_needed')),
  screening_sent_at timestamptz,

  -- staff decision
  decision_note    text check (char_length(decision_note) <= 2000),
  decided_at       timestamptz,
  decided_by       uuid references auth.users(id),

  -- application fee tracking (amount decided by Brian; collected in office until Stage 3)
  fee_status       text not null default 'unpaid' check (fee_status in ('unpaid','paid_office','waived')),

  ip_hash          text      -- salted hash only, for abuse limits. Never the raw IP.
);

create index applications_status_created_idx on public.applications (status, created_at desc);
create index applications_email_idx on public.applications (lower(email));

create trigger applications_updated_at before update on public.applications
  for each row execute function public.set_updated_at();

-- guard: reject SSN-like / card-like text in anything the visitor can type
create or replace function public.applications_guard()
returns trigger language plpgsql as $$
begin
  if public.looks_sensitive(concat_ws(' | ',
        new.full_name, new.email, new.phone, new.current_address, new.move_in_current,
        new.current_landlord, new.landlord_phone, new.reason_leaving, new.employer,
        new.job_title, new.employer_phone, new.employed_since, new.other_income_src,
        new.comments, new.occupants::text, new.pets::text, new.vehicles::text, new.refs::text))
  then
    raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
  end if;
  return new;
end $$;

create trigger applications_guard_trg before insert or update on public.applications
  for each row execute function public.applications_guard();

alter table public.applications enable row level security;
-- No policy for anon or authenticated INSERT: public submissions go through the Edge Function only.
create policy applications_staff_read on public.applications
  for select to authenticated using (public.is_staff(array['admin','manager']));
create policy applications_staff_update on public.applications
  for update to authenticated
  using (public.is_staff(array['admin','manager']))
  with check (public.is_staff(array['admin','manager']));
create policy applications_admin_delete on public.applications
  for delete to authenticated using (public.is_staff(array['admin']));

-- ---------- maintenance requests --------------------------------------

create sequence public.maintenance_no_seq start 5001;

create table public.maintenance_requests (
  id               uuid primary key default gen_random_uuid(),
  ticket_no        bigint not null unique default nextval('public.maintenance_no_seq'),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  status           text not null default 'new'
                   check (status in ('new','seen','scheduled','in_progress','done','cancelled')),
  urgency          text not null default 'routine' check (urgency in ('routine','urgent','emergency')),
  category         text not null check (category in
                    ('plumbing','electrical','heating_cooling','appliance','doors_locks_windows',
                     'pests','walls_floors_ceilings','smoke_detector','washer_dryer','other')),

  unit             text not null check (char_length(unit) between 1 and 40),
  reporter_name    text not null check (char_length(reporter_name) between 2 and 120),
  phone            text not null check (char_length(phone) between 7 and 30),
  email            text check (email is null or (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 200)),
  description      text not null check (char_length(description) between 5 and 2000),
  permission_to_enter text not null check (permission_to_enter in ('yes','call_first')),
  pets_in_unit     boolean not null default false,

  photo_paths      text[] not null default '{}' check (cardinality(photo_paths) <= 4),

  -- staff side
  unit_verified    boolean not null default false,   -- Brandie confirms name + unit match a tenant
  assigned_to      uuid references auth.users(id),
  scheduled_for    timestamptz,
  completed_at     timestamptz,
  cost             numeric(10,2) check (cost is null or cost >= 0),
  internal_notes   text check (char_length(internal_notes) <= 4000),

  ip_hash          text
);

create index maint_status_created_idx on public.maintenance_requests (status, created_at desc);
create index maint_unit_idx on public.maintenance_requests (unit);

create trigger maint_updated_at before update on public.maintenance_requests
  for each row execute function public.set_updated_at();

create or replace function public.maintenance_guard()
returns trigger language plpgsql as $$
begin
  if public.looks_sensitive(concat_ws(' | ', new.unit, new.reporter_name, new.phone, new.email, new.description)) then
    raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
  end if;
  if new.status = 'done' and new.completed_at is null then
    new.completed_at := now();
  end if;
  return new;
end $$;

create trigger maint_guard_trg before insert or update on public.maintenance_requests
  for each row execute function public.maintenance_guard();

alter table public.maintenance_requests enable row level security;
create policy maint_staff_read on public.maintenance_requests
  for select to authenticated using (public.is_staff(array['admin','manager','maintenance']));
create policy maint_staff_update on public.maintenance_requests
  for update to authenticated
  using (public.is_staff(array['admin','manager','maintenance']))
  with check (public.is_staff(array['admin','manager','maintenance']));
create policy maint_admin_delete on public.maintenance_requests
  for delete to authenticated using (public.is_staff(array['admin']));

-- ---------- activity log (who did what, when) -------------------------

create table public.activity_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor      uuid,                                   -- null = public form / system
  entity     text not null check (entity in ('application','maintenance')),
  entity_id  uuid not null,
  action     text not null,
  detail     jsonb not null default '{}'::jsonb
);
create index activity_entity_idx on public.activity_log (entity, entity_id, at desc);
alter table public.activity_log enable row level security;
create policy activity_staff_read on public.activity_log
  for select to authenticated using (public.is_staff(array['admin','manager','maintenance']));
-- no insert/update/delete policies: only the triggers below write (security definer)

create or replace function public.log_created()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.activity_log (actor, entity, entity_id, action, detail)
  values (null, tg_argv[0], new.id, 'created', jsonb_build_object('status', new.status));
  return new;
end $$;

create or replace function public.log_status_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    insert into public.activity_log (actor, entity, entity_id, action, detail)
    values (auth.uid(), tg_argv[0], new.id, 'status_changed',
            jsonb_build_object('from', old.status, 'to', new.status));
  end if;
  return new;
end $$;

create trigger applications_log_ins after insert on public.applications
  for each row execute function public.log_created('application');
create trigger applications_log_upd after update on public.applications
  for each row execute function public.log_status_change('application');
create trigger maint_log_ins after insert on public.maintenance_requests
  for each row execute function public.log_created('maintenance');
create trigger maint_log_upd after update on public.maintenance_requests
  for each row execute function public.log_status_change('maintenance');

-- ---------- abuse limits (service role only) --------------------------

create table public.submission_attempts (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  kind     text not null check (kind in ('application','maintenance')),
  ip_hash  text not null
);
create index submission_attempts_idx on public.submission_attempts (kind, ip_hash, at desc);
alter table public.submission_attempts enable row level security;  -- no policies = nobody but service role

-- ---------- lock down default grants ----------------------------------
-- Supabase grants table rights to anon/authenticated by default; RLS is the
-- real gate, but remove what the public never needs.

revoke all on public.applications, public.maintenance_requests, public.activity_log,
              public.staff_roles, public.submission_attempts from anon;
revoke insert on public.applications, public.maintenance_requests from authenticated;
revoke all on public.submission_attempts from authenticated;

-- ---------- private photo bucket --------------------------------------
-- 5 MB per file, images only. Visitors upload with one-time signed URLs that
-- the Edge Function hands out; only staff can read.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('maintenance-photos', 'maintenance-photos', false, 5242880,
        array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

create policy maintenance_photos_staff_read on storage.objects
  for select to authenticated
  using (bucket_id = 'maintenance-photos'
         and public.is_staff(array['admin','manager','maintenance']));

-- ---------- retention note --------------------------------------------
-- Suggested (needs Brian's OK): delete denied/withdrawn applications after 12 months.
-- ---------- advisor fixes (applied after first Supabase advisor run, Dec 5 2026) ----

-- 1. Pin search_path on plain functions
alter function public.set_updated_at()        set search_path = '';
alter function public.looks_sensitive(text)   set search_path = '';
alter function public.applications_guard()    set search_path = '';
alter function public.maintenance_guard()     set search_path = '';

-- 2. SECURITY DEFINER functions: nobody calls them over the API except signed-in
--    staff checks inside RLS (is_staff / staff_role). Trigger-only ones get no API access at all.
revoke execute on function public.is_staff(text[])   from public, anon;
revoke execute on function public.staff_role()       from public, anon;
revoke execute on function public.log_created()      from public, anon, authenticated;
revoke execute on function public.log_status_change() from public, anon, authenticated;
grant  execute on function public.is_staff(text[])   to authenticated;
grant  execute on function public.staff_role()       to authenticated;

-- 3. staff_roles policies: evaluate auth.uid() once, and one SELECT policy only
drop policy staff_roles_read_own on public.staff_roles;
drop policy staff_roles_admin_write on public.staff_roles;
create policy staff_roles_read on public.staff_roles
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff(array['admin']));
create policy staff_roles_admin_insert on public.staff_roles
  for insert to authenticated with check (public.is_staff(array['admin']));
create policy staff_roles_admin_update on public.staff_roles
  for update to authenticated
  using (public.is_staff(array['admin'])) with check (public.is_staff(array['admin']));
create policy staff_roles_admin_delete on public.staff_roles
  for delete to authenticated using (public.is_staff(array['admin']));

-- 4. Index the staff foreign keys
create index applications_decided_by_idx      on public.applications (decided_by);
create index maintenance_assigned_to_idx      on public.maintenance_requests (assigned_to);

-- 5. submission_attempts: explicit "nobody" policy (service role bypasses RLS)
create policy submission_attempts_no_access on public.submission_attempts
  for all to anon, authenticated using (false) with check (false);

-- ---------- staff screen migration "stage1_staff_screen" (applied Dec 5 2026) ----------
-- 1. staff_notes: append-only internal notes. Author is stamped from the login by trigger; staff cannot edit or delete.
-- 2. Staff may change only applications.status and maintenance status / scheduled_for / unit_verified (column grants).
-- 3. applications.decided_by / decided_at are stamped by trigger when status becomes approved or denied.
create table public.staff_notes (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  entity      text not null check (entity in ('application','maintenance')),
  entity_id   uuid not null,
  author      uuid references auth.users(id) on delete set null,
  author_name text,
  body        text not null check (char_length(btrim(body)) between 1 and 2000)
);
create index staff_notes_entity_idx on public.staff_notes (entity, entity_id, created_at desc);
create index staff_notes_author_idx on public.staff_notes (author);
alter table public.staff_notes enable row level security;
create policy staff_notes_read on public.staff_notes
  for select to authenticated
  using ( (entity = 'application' and public.is_staff(array['admin','manager']))
       or (entity = 'maintenance' and public.is_staff(array['admin','manager','maintenance'])) );
create policy staff_notes_insert on public.staff_notes
  for insert to authenticated
  with check ( author = (select auth.uid())
     and ( (entity = 'application' and public.is_staff(array['admin','manager']))
        or (entity = 'maintenance' and public.is_staff(array['admin','manager','maintenance'])) ) );

create or replace function public.staff_notes_guard()
returns trigger language plpgsql set search_path = '' as $$
declare nm text;
begin
  new.author := auth.uid();
  select display_name into nm from public.staff_roles where user_id = auth.uid();
  new.author_name := nm;
  new.body := btrim(new.body);
  if public.looks_sensitive(new.body) then
    raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
  end if;
  if new.entity = 'application' and not exists (select 1 from public.applications where id = new.entity_id) then
    raise exception 'Unknown application' using errcode = '23503';
  end if;
  if new.entity = 'maintenance' and not exists (select 1 from public.maintenance_requests where id = new.entity_id) then
    raise exception 'Unknown maintenance request' using errcode = '23503';
  end if;
  return new;
end $$;
create trigger staff_notes_guard_trg before insert on public.staff_notes
  for each row execute function public.staff_notes_guard();

create or replace function public.log_note_added()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.activity_log (actor, entity, entity_id, action, detail)
  values (new.author, new.entity, new.entity_id, 'note_added', '{}'::jsonb);
  return new;
end $$;
revoke execute on function public.log_note_added() from public, anon, authenticated;
create trigger staff_notes_log_ins after insert on public.staff_notes
  for each row execute function public.log_note_added();

revoke all on public.staff_notes from anon;
revoke update, delete, truncate, references, trigger on public.staff_notes from authenticated;
revoke insert on public.staff_notes from authenticated;
grant insert (entity, entity_id, body) on public.staff_notes to authenticated;

revoke update on public.applications, public.maintenance_requests from authenticated;
grant update (status) on public.applications to authenticated;
grant update (status, scheduled_for, unit_verified) on public.maintenance_requests to authenticated;

create or replace function public.applications_decide()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    if new.status in ('approved','denied') then
      new.decided_by := auth.uid();
      new.decided_at := now();
    else
      new.decided_by := null;
      new.decided_at := null;
    end if;
  end if;
  return new;
end $$;
create trigger applications_decide_trg before update on public.applications
  for each row execute function public.applications_decide();
