-- 78: Staff usage tracking (preview only, Dec 15 2026). ADDITIVE ONLY.
-- New tables + triggers that ONLY insert into the new usage_activity_log. Every trigger body is wrapped in
-- EXCEPTION WHEN OTHERS so a logging failure can never block the original write. No existing table, policy,
-- function or trigger is changed. Read access: owner (is_owner()) or the staff_owner_view bot role (read only),
-- via can_view_owner(). Never the admin role.
-- Counts only: the log stores who / feature / action / table / time. No record contents, names, amounts or IPs.

create table if not exists public.usage_activity_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor uuid,
  kind text not null check (kind in ('sign_in','page_view','insert','update','delete')),
  feature text not null,
  tbl text,
  row_id text,
  page text,
  site text
);
create index if not exists usage_activity_log_actor_at on public.usage_activity_log (actor, at desc);
create index if not exists usage_activity_log_at on public.usage_activity_log (at desc);
alter table public.usage_activity_log enable row level security;
revoke all on public.usage_activity_log from anon, authenticated;

create table if not exists public.usage_pb_daily (
  pull_date date not null,
  metric text not null check (metric in ('new_leases','move_ins','move_outs','renewals','other_lease_activity','deposits','receipt_lines','work_orders')),
  n integer,
  period_start date,
  period_end date,
  source_file text,
  note text,
  loaded_at timestamptz not null default now(),
  primary key (pull_date, metric)
);
alter table public.usage_pb_daily enable row level security;
revoke all on public.usage_pb_daily from anon, authenticated;

-- feature name from table
create or replace function public.usage_feature_of(p_tbl text) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_tbl in ('lease_drafts','lease_signings','lease_documents','lease_draft_events','lease_signing_events') then 'leases'
    when p_tbl in ('move_in_checklists') then 'checklist'
    when p_tbl in ('leases','residents','lease_residents','resident_contacts','resident_emergency_contacts','units','staff_notes','data_issues','tenant_invites') then 'tenant_records'
    when p_tbl in ('bills_submitted') then 'bills'
    when p_tbl in ('work_orders','maintenance_requests','maintenance_log','equipment_register') then 'work_orders'
    when p_tbl in ('payments','charges','payment_allocations','stripe_payments') then 'rent_receipts'
    when p_tbl in ('applications','tour_requests') then 'applications_showings'
    when p_tbl in ('plant_log','property_log','log_attachments') then 'property_logs'
    else 'other' end
$$;

-- row trigger: logs who did what. Never raises.
create or replace function public.usage_log_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid;
  v_row text;
  r jsonb;
begin
  begin
    v_actor := auth.uid();
    if tg_table_name in ('lease_draft_events') then
      v_actor := coalesce((case when tg_op = 'DELETE' then old.actor_user else new.actor_user end), v_actor);
    end if;
    -- only staff logins are logged (owner, admins, manager, staff bots); tenants/applicants/system writes are skipped
    if v_actor is not null and exists (select 1 from public.staff_roles s where s.user_id = v_actor) then
      r := to_jsonb(case when tg_op = 'DELETE' then old else new end);
      v_row := left(coalesce(r ->> 'id', ''), 64);
      insert into public.usage_activity_log (actor, kind, feature, tbl, row_id)
      values (v_actor, lower(tg_op), public.usage_feature_of(tg_table_name), tg_table_name, v_row);
    end if;
  exception when others then
    null;
  end;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

-- sign-ins: auth.users.last_sign_in_at changes on each sign-in
create or replace function public.usage_log_sign_in() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    if new.last_sign_in_at is distinct from old.last_sign_in_at and new.last_sign_in_at is not null
       and exists (select 1 from public.staff_roles s where s.user_id = new.id) then
      insert into public.usage_activity_log (at, actor, kind, feature)
      values (new.last_sign_in_at, new.id, 'sign_in', 'sign_in');
    end if;
  exception when others then
    null;
  end;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['lease_drafts','lease_signings','lease_documents','lease_draft_events',
                           'move_in_checklists','leases','residents','lease_residents','resident_contacts',
                           'resident_emergency_contacts','staff_notes','data_issues','tenant_invites',
                           'bills_submitted','work_orders','maintenance_requests','maintenance_log','equipment_register',
                           'payments','charges','applications','tour_requests','plant_log','property_log','log_attachments']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists usage_log_trg on public.%I', t);
      execute format('create trigger usage_log_trg after insert or update or delete on public.%I for each row execute function public.usage_log_row()', t);
    end if;
  end loop;
end $$;

drop trigger if exists usage_sign_in_trg on auth.users;
create trigger usage_sign_in_trg after update of last_sign_in_at on auth.users
  for each row execute function public.usage_log_sign_in();

-- page views: called by the preview-only logger. Staff logins only. Page name only, no IP, no query string.
create or replace function public.usage_log_page_view(p_page text, p_site text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  begin
    if auth.uid() is null or not exists (select 1 from public.staff_roles s where s.user_id = auth.uid()) then
      return;
    end if;
    -- at most one view per user per page per 2 minutes
    if exists (select 1 from public.usage_activity_log l where l.actor = auth.uid() and l.kind = 'page_view'
               and l.page = left(p_page, 80) and l.at > now() - interval '2 minutes') then
      return;
    end if;
    insert into public.usage_activity_log (actor, kind, feature, page, site)
    values (auth.uid(), 'page_view', 'page', left(regexp_replace(coalesce(p_page, ''), '[?#].*$', ''), 80),
            case when p_site in ('preview','live','local') then p_site else null end);
  exception when others then
    null;
  end;
end $$;
revoke all on function public.usage_log_page_view(text, text) from public, anon;
grant execute on function public.usage_log_page_view(text, text) to authenticated;

-- dashboard: counts only, owner or staff_owner_view (read only)
create or replace function public.usage_dashboard(p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  d integer := least(greatest(coalesce(p_days, 30), 1), 365);
  since timestamptz := (now() at time zone 'America/Chicago')::date - (d - 1);
  res jsonb;
begin
  if not coalesce(public.can_view_owner(), false) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  since := since at time zone 'America/Chicago';
  with people as (
    select s.user_id, s.display_name, s.role,
           (s.role = 'staff_owner_view' or u.email like '%@mail.grokbot.com') as is_bot,
           u.last_sign_in_at
      from public.staff_roles s join auth.users u on u.id = s.user_id
     where coalesce(u.email, '') not like 'breine+%'
       and coalesce(u.email, '') not like '%@example.com'
       and (u.banned_until is null or u.banned_until < now())
  ),
  ev as (
    select l.*, (l.at at time zone 'America/Chicago')::date as day
      from public.usage_activity_log l
  ),
  per as (
    select p.user_id, p.display_name, p.role, p.is_bot,
      (select max(x) from (values (p.last_sign_in_at),
         ((select max(e.at) from ev e where e.actor = p.user_id))) v(x)) as last_active,
      p.last_sign_in_at,
      (select count(*) from ev e where e.actor = p.user_id and e.kind = 'sign_in' and e.at >= since) as sign_ins,
      (select count(distinct e.day) from ev e where e.actor = p.user_id and e.kind = 'page_view' and e.at >= since) as active_days,
      (select count(*) from ev e where e.actor = p.user_id and e.kind = 'page_view' and e.at >= since) as page_views,
      (select coalesce(jsonb_object_agg(f.feature, f.n), '{}'::jsonb) from (
          select e.feature, count(*) n from ev e
           where e.actor = p.user_id and e.kind in ('insert','update','delete') and e.at >= since
             and e.tbl is distinct from 'lease_draft_events'
           group by e.feature) f) as actions,
      (select coalesce(jsonb_object_agg(to_char(g.day, 'YYYY-MM-DD'), g.n), '{}'::jsonb) from (
          select e.day, count(*) n from ev e
           where e.actor = p.user_id and e.kind = 'sign_in' and e.at >= since group by e.day) g) as sign_ins_by_day,
      (select coalesce(jsonb_object_agg(g.page, g.n), '{}'::jsonb) from (
          select e.page, count(*) n from ev e
           where e.actor = p.user_id and e.kind = 'page_view' and e.at >= since group by e.page) g) as pages
    from people p
  ),
  site as (
    select
      (select count(*) from public.lease_drafts x where x.created_at >= since and coalesce(x.created_by, '00000000-0000-0000-0000-000000000000') not in (select u.id from auth.users u where u.email like 'breine+%' or u.email like '%@example.com')) as lease_drafts,
      (select count(*) from ev e where e.feature = 'leases' and e.kind in ('insert','update','delete') and e.at >= since and e.tbl is distinct from 'lease_draft_events') as lease_actions,
      (select count(*) from ev e where e.feature = 'checklist' and e.kind in ('insert','update','delete') and e.at >= since) as checklist_actions,
      (select count(*) from ev e where e.feature = 'tenant_records' and e.kind in ('insert','update','delete') and e.at >= since) as tenant_record_actions,
      (select count(*) from public.bills_submitted b where b.created_at >= since and coalesce(b.submitted_by_email, '') not like 'breine+%') as bills,
      (select count(*) from ev e where e.feature = 'work_orders' and e.kind in ('insert','update','delete') and e.at >= since) as work_order_actions,
      (select count(*) from ev e where e.feature = 'rent_receipts' and e.kind = 'insert' and e.at >= since) as receipts_entered
  )
  select jsonb_build_object(
    'days', d,
    'since', (since at time zone 'America/Chicago')::date,
    'today', (now() at time zone 'America/Chicago')::date,
    'generated_at', now(),
    'log_started', (select min(at) from public.usage_activity_log),
    'people', (select coalesce(jsonb_agg(to_jsonb(per) order by per.is_bot, per.display_name), '[]'::jsonb) from per),
    'site', (select to_jsonb(site) from site),
    'pb', (select coalesce(jsonb_agg(to_jsonb(x) order by x.pull_date desc, x.metric), '[]'::jsonb)
             from (select pull_date, metric, n, period_start, period_end, note from public.usage_pb_daily
                    where pull_date >= (since at time zone 'America/Chicago')::date) x)
  ) into res;
  return res;
end $$;
revoke all on function public.usage_dashboard(integer) from public, anon;
grant execute on function public.usage_dashboard(integer) to authenticated;

-- start the sign-in history from each staff login's last known sign-in (one row each; earlier sign-ins were not kept)
insert into public.usage_activity_log (at, actor, kind, feature)
select u.last_sign_in_at, u.id, 'sign_in', 'sign_in'
  from auth.users u join public.staff_roles s on s.user_id = u.id
 where u.last_sign_in_at is not null
   and not exists (select 1 from public.usage_activity_log l where l.actor = u.id and l.kind = 'sign_in');
