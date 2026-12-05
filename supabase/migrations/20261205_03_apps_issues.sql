-- Stage 3c (Dec 5, 2026): application review fields + "issues to verify" for the rent roll.

-- ---------- applications: review fields staff may edit ----------
alter table public.applications add column offered_unit_id uuid references public.units(id) on delete set null;
create index applications_offered_unit_idx on public.applications(offered_unit_id);

create or replace function public.applications_review_stamp()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.screening_status = 'invited' and old.screening_status is distinct from 'invited' and new.screening_sent_at is null then
    new.screening_sent_at := now();
  end if;
  return new;
end $$;
create trigger applications_review_stamp_trg before update on public.applications for each row execute function public.applications_review_stamp();
revoke execute on function public.applications_review_stamp() from public, anon, authenticated;
grant update (status, decision_note, screening_status, fee_status, offered_unit_id, unit_type_pref, move_in_date) on public.applications to authenticated;

-- log field changes that matter (screening / fee / offered unit) alongside status changes
create or replace function public.log_application_review()
returns trigger language plpgsql security definer set search_path = '' as $$
declare d jsonb := '{}'::jsonb;
begin
  if new.screening_status is distinct from old.screening_status then d := d || jsonb_build_object('screening', new.screening_status); end if;
  if new.fee_status is distinct from old.fee_status then d := d || jsonb_build_object('fee', new.fee_status); end if;
  if new.offered_unit_id is distinct from old.offered_unit_id then d := d || jsonb_build_object('offered_unit', new.offered_unit_id); end if;
  if new.decision_note is distinct from old.decision_note then d := d || jsonb_build_object('decision_note', 'edited'); end if;
  if d <> '{}'::jsonb then
    insert into public.activity_log (actor, entity, entity_id, action, detail) values (auth.uid(), 'application', new.id, 'review_updated', d);
  end if;
  return new;
end $$;
create trigger applications_log_review after update on public.applications for each row execute function public.log_application_review();
revoke execute on function public.log_application_review() from public, anon, authenticated;

-- ---------- unit label helper: "402-05" style for the 400-block buildings, else the unit number ----------
create or replace function public.unit_label(p_building text, p_unit text)
returns text language sql immutable set search_path = '' as $$
  select case when p_building ~ '^\d{3} ' and p_unit ~ '^\d{1,2}$' then substring(p_building from '^(\d{3})') || '-' || p_unit
              else p_unit end
$$;

-- ---------- data issues ----------
create table public.data_issues (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null references public.properties(id),
  unit_id         uuid references public.units(id) on delete cascade,
  lease_id        uuid references public.leases(id) on delete cascade,
  check_key       text not null unique,            -- e.g. past_end:<lease id>; manual issues get manual:<uuid>
  kind            text not null check (kind in ('duplicate_resident','lease_note','past_end','no_floor_plan','no_primary','vacant_with_lease','manual')),
  summary         text not null check (char_length(summary) <= 500),
  status          text not null default 'open' check (status in ('open','verified','fixed','dismissed')),
  resolution_note text check (char_length(resolution_note) <= 2000),
  resolved_by     uuid references auth.users(id) on delete set null,
  resolved_at     timestamptz,
  auto            boolean not null default true,
  last_seen_at    timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index data_issues_property_status_idx on public.data_issues(property_id, status);
create index data_issues_unit_idx on public.data_issues(unit_id);
create index data_issues_lease_idx on public.data_issues(lease_id);
create index data_issues_resolved_by_idx on public.data_issues(resolved_by);
create trigger data_issues_updated before update on public.data_issues for each row execute function public.set_updated_at();

create or replace function public.data_issues_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if public.looks_sensitive(concat_ws(' | ', new.summary, new.resolution_note)) then
    raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    if new.status = 'open' then new.resolved_by := null; new.resolved_at := null;
    else new.resolved_by := coalesce(auth.uid(), new.resolved_by); new.resolved_at := now(); end if;
  end if;
  return new;
end $$;
create trigger data_issues_guard_trg before insert or update on public.data_issues for each row execute function public.data_issues_guard();
revoke execute on function public.data_issues_guard() from public, anon, authenticated;
create trigger data_issues_log_upd after update on public.data_issues for each row execute function public.log_status_change('data_issue');

-- Re-run the automatic checks for one property. New problems are added as open; open automatic issues
-- that are no longer detected are marked fixed. Issues staff already verified/dismissed are left alone.
create or replace function public.refresh_data_issues(p_property uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare n integer;
begin
  if not public.is_staff(array['admin','manager']) then raise exception 'Not allowed' using errcode = '42501'; end if;
  create temp table _found (check_key text primary key, kind text, unit_id uuid, lease_id uuid, summary text) on commit drop;

  insert into _found
  select 'duplicate_resident:' || lower(r.full_name), 'duplicate_resident', min(u.id::text)::uuid, null,
         'Same resident name on more than one current lease: ' || string_agg(public.unit_label(u.building, u.unit_number), ' and ' order by u.building, u.unit_number)
           || '. Transfer, two leases, or two different people?'
  from public.leases l join public.units u on u.id = l.unit_id
  join public.lease_residents lr on lr.lease_id = l.id join public.residents r on r.id = lr.resident_id
  where l.is_current and l.property_id = p_property
  group by lower(r.full_name) having count(distinct u.id) > 1
  on conflict do nothing;

  insert into _found
  select 'lease_note:' || l.id, 'lease_note', u.id, l.id, 'Unit ' || public.unit_label(u.building, u.unit_number) || ': ' || left(l.notes, 400)
  from public.leases l join public.units u on u.id = l.unit_id
  where l.is_current and l.property_id = p_property and l.notes ~* '(verify|garbled|no tenant|check)'
  on conflict do nothing;

  insert into _found
  select 'past_end:' || l.id, 'past_end', u.id, l.id,
         'Unit ' || public.unit_label(u.building, u.unit_number) || ': lease end date ' || to_char(l.end_date, 'MM/DD/YYYY') || ' has passed. Month-to-month, or is a renewal missing?'
  from public.leases l join public.units u on u.id = l.unit_id
  where l.is_current and l.property_id = p_property and l.end_date < (now() at time zone 'America/Chicago')::date
  on conflict do nothing;

  insert into _found
  select 'no_floor_plan:' || u.id, 'no_floor_plan', u.id, null, 'Unit ' || public.unit_label(u.building, u.unit_number) || ': no floor plan on file.'
  from public.units u where u.property_id = p_property and u.floor_plan is null
  on conflict do nothing;

  insert into _found
  select 'no_primary:' || u.id, 'no_primary', u.id, l.id, 'Unit ' || public.unit_label(u.building, u.unit_number) || ': occupied but no primary resident on the lease.'
  from public.units u left join public.leases l on l.unit_id = u.id and l.is_current
  where u.property_id = p_property and u.status = 'occupied'
    and not exists (select 1 from public.lease_residents lr where lr.lease_id = l.id and lr.role = 'primary')
  on conflict do nothing;

  insert into _found
  select 'vacant_with_lease:' || u.id, 'vacant_with_lease', u.id, l.id, 'Unit ' || public.unit_label(u.building, u.unit_number) || ': marked vacant but has a current lease.'
  from public.units u join public.leases l on l.unit_id = u.id and l.is_current
  where u.property_id = p_property and u.status = 'vacant'
  on conflict do nothing;

  insert into public.data_issues (property_id, unit_id, lease_id, check_key, kind, summary)
  select p_property, f.unit_id, f.lease_id, f.check_key, f.kind, f.summary from _found f
  on conflict (check_key) do update set summary = excluded.summary, last_seen_at = now(),
     status = case when public.data_issues.status = 'fixed' and public.data_issues.resolution_note = 'No longer detected.' then 'open' else public.data_issues.status end;

  update public.data_issues d set status = 'fixed', resolution_note = 'No longer detected.'
  where d.property_id = p_property and d.auto and d.status = 'open'
    and not exists (select 1 from _found f where f.check_key = d.check_key);

  select count(*) into n from public.data_issues where property_id = p_property and status = 'open';
  return n;
end $$;
revoke execute on function public.refresh_data_issues(uuid) from public, anon;
grant execute on function public.refresh_data_issues(uuid) to authenticated;

alter table public.data_issues enable row level security;
create policy data_issues_staff_read on public.data_issues for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance'])));
create policy data_issues_staff_insert on public.data_issues for insert to authenticated
  with check ((select public.is_staff(array['admin','manager'])));
create policy data_issues_staff_update on public.data_issues for update to authenticated
  using ((select public.is_staff(array['admin','manager']))) with check ((select public.is_staff(array['admin','manager'])));
revoke all on public.data_issues from anon, authenticated;
grant select on public.data_issues to authenticated;
grant insert (property_id, unit_id, lease_id, check_key, kind, summary, auto) on public.data_issues to authenticated;
grant update (status, resolution_note, summary, last_seen_at) on public.data_issues to authenticated;
