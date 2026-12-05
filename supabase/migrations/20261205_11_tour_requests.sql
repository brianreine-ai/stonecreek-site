-- Online showing ("tour") booking. Public can INSERT a request (validated by trigger) and read open slots via RPC only.
-- Staff (admin/manager) read/update. No emails/texts are sent by anything here.
create table if not exists public.tour_slot_rules (
  id bigint generated always as identity primary key,
  property_id uuid not null references public.properties(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6),   -- 0=Sunday (Postgres dow)
  start_time time not null,
  end_time time not null check (end_time > start_time),
  slot_minutes smallint not null default 30 check (slot_minutes between 10 and 240),
  active boolean not null default true
);
create table if not exists public.tour_blackouts (
  id bigint generated always as identity primary key,
  property_id uuid not null references public.properties(id) on delete cascade,
  day date not null,
  reason text,
  unique (property_id, day)
);
create table if not exists public.tour_requests (
  id uuid primary key default gen_random_uuid(),
  ref text unique,
  property_id uuid not null references public.properties(id),
  floor_plan text not null default 'Not sure',
  slot_start timestamptz not null,
  slot_minutes smallint not null default 30,
  full_name text not null,
  phone text not null,
  email text,
  notes text,
  status text not null default 'requested' check (status in ('requested','confirmed','cancelled','completed','no_show')),
  staff_note text,
  handled_by uuid,
  handled_by_name text,
  handled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists tour_requests_one_per_slot on public.tour_requests(property_id, slot_start) where status in ('requested','confirmed');
create index if not exists tour_requests_slot_idx on public.tour_requests(slot_start);
create sequence if not exists public.tour_ref_seq start 8001;

alter table public.tour_slot_rules enable row level security;
alter table public.tour_blackouts enable row level security;
alter table public.tour_requests enable row level security;

-- Default slots: Stone Creek Mon-Fri 9:00-17:00, 30 minutes (office hours). Edit rows to change.
insert into public.tour_slot_rules(property_id, weekday, start_time, end_time, slot_minutes)
select p.id, d, '09:00', '17:00', 30 from public.properties p, generate_series(1,5) d
where p.code='stone-creek' and not exists (select 1 from public.tour_slot_rules r where r.property_id=p.id);

-- Open slots (no personal data). Times are America/Chicago office time. Min lead 2 hours, max 30 days.
create or replace function public.tour_open_slots(p_property text default 'stone-creek', p_from date default null, p_days int default 14)
returns table(slot_start timestamptz, slot_minutes smallint)
language sql stable security definer set search_path = '' as $$
  with p as (select id from public.properties where code = p_property and active),
  days as (
    select d::date as day from generate_series(
      coalesce(p_from, (now() at time zone 'America/Chicago')::date),
      coalesce(p_from, (now() at time zone 'America/Chicago')::date) + least(greatest(coalesce(p_days,14),1),30) - 1,
      interval '1 day') d
  ),
  s as (
    select (t at time zone 'America/Chicago') as slot_start, r.slot_minutes, r.property_id
    from days dy
    join public.tour_slot_rules r on r.active and r.weekday = extract(dow from dy.day) and r.property_id in (select id from p)
    cross join lateral generate_series(dy.day + r.start_time, dy.day + r.end_time - make_interval(mins => r.slot_minutes::int), make_interval(mins => r.slot_minutes::int)) t
    where not exists (select 1 from public.tour_blackouts b where b.property_id = r.property_id and b.day = dy.day)
  )
  select s.slot_start, s.slot_minutes from s
  where s.slot_start > now() + interval '2 hours' and s.slot_start < now() + interval '31 days'
    and not exists (select 1 from public.tour_requests q where q.property_id = s.property_id and q.slot_start = s.slot_start and q.status in ('requested','confirmed'))
  order by 1;
$$;
revoke all on function public.tour_open_slots(text, date, int) from public;
grant execute on function public.tour_open_slots(text, date, int) to anon, authenticated;

create or replace function public.tour_requests_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare staff boolean := public.is_staff(array['admin','manager']); ok boolean; nm text;
begin
  if tg_op = 'INSERT' then
    if new.property_id is null then select id into new.property_id from public.properties where code='stone-creek'; end if;
    new.full_name := btrim(coalesce(new.full_name,'')); new.phone := btrim(coalesce(new.phone,''));
    new.email := nullif(lower(btrim(coalesce(new.email,''))),''); new.notes := nullif(btrim(coalesce(new.notes,'')),'');
    new.floor_plan := coalesce(nullif(btrim(new.floor_plan),''),'Not sure');
    if new.floor_plan not in ('Evangeline','Feliciana','Vermillion','Acadianne','Any 1 bedroom','Not sure') then
      raise exception 'Unknown floor plan' using errcode='22023'; end if;
    if length(new.full_name) < 2 or length(new.full_name) > 100 then raise exception 'Please enter your name' using errcode='22023'; end if;
    if length(regexp_replace(new.phone,'\D','','g')) not between 10 and 11 then raise exception 'Please enter a 10-digit phone number' using errcode='22023'; end if;
    if new.email is not null and (length(new.email) > 200 or new.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'Please check your email address' using errcode='22023'; end if;
    if length(coalesce(new.notes,'')) > 1000 then raise exception 'Note is too long' using errcode='22023'; end if;
    if public.looks_sensitive(coalesce(new.notes,'')||' '||new.full_name) then
      raise exception 'Please do not include Social Security or card numbers.' using errcode='22023'; end if;
    if not staff then
      new.status := 'requested'; new.staff_note := null; new.handled_by := null; new.handled_by_name := null; new.handled_at := null;
      -- Basic abuse limits: 2 open requests per phone, 40 public requests per hour overall.
      if (select count(*) from public.tour_requests q where q.status in ('requested','confirmed') and q.slot_start > now()
          and regexp_replace(q.phone,'\D','','g') = regexp_replace(new.phone,'\D','','g')) >= 2 then
        raise exception 'You already have showings booked. Please call the office to change them.' using errcode='22023'; end if;
      if (select count(*) from public.tour_requests q where q.created_at > now() - interval '1 hour') >= 40 then
        raise exception 'Booking is busy right now. Please call the office.' using errcode='22023'; end if;
    end if;
    select exists (select 1 from public.tour_open_slots((select code from public.properties where id=new.property_id), null, 30) o where o.slot_start = new.slot_start) into ok;
    if not ok then raise exception 'That time is no longer open. Please pick another.' using errcode='23505'; end if;
    select r.slot_minutes into new.slot_minutes from public.tour_slot_rules r where r.property_id=new.property_id and r.active
      and r.weekday = extract(dow from (new.slot_start at time zone 'America/Chicago')) limit 1;
    new.id := coalesce(new.id, gen_random_uuid());
    new.ref := 'T-' || nextval('public.tour_ref_seq');
    new.created_at := now(); new.updated_at := now();
  else
    if new.status is distinct from old.status or new.staff_note is distinct from old.staff_note then
      new.handled_by := auth.uid(); select display_name into nm from public.staff_roles where user_id = auth.uid();
      new.handled_by_name := nm; new.handled_at := now();
    end if;
    if public.looks_sensitive(coalesce(new.staff_note,'')) then raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode='22023'; end if;
    -- identity fields stay as submitted
    new.id := old.id; new.ref := old.ref; new.property_id := old.property_id; new.created_at := old.created_at;
    new.full_name := old.full_name; new.phone := old.phone; new.email := old.email; new.notes := old.notes;
    if new.slot_start is distinct from old.slot_start and new.status in ('requested','confirmed') and exists (
      select 1 from public.tour_requests q where q.property_id=new.property_id and q.slot_start=new.slot_start and q.id<>new.id and q.status in ('requested','confirmed')) then
      raise exception 'That time is already booked.' using errcode='23505'; end if;
    new.updated_at := now();
  end if;
  return new;
end $$;
revoke all on function public.tour_requests_guard() from public, anon, authenticated;
drop trigger if exists tour_requests_guard_trg on public.tour_requests;
create trigger tour_requests_guard_trg before insert or update on public.tour_requests for each row execute function public.tour_requests_guard();

-- Grants / policies
revoke all on public.tour_requests from anon, authenticated;
grant insert (floor_plan, slot_start, full_name, phone, email, notes) on public.tour_requests to anon;
grant select, update on public.tour_requests to authenticated;
grant insert (floor_plan, slot_start, full_name, phone, email, notes) on public.tour_requests to authenticated;
drop policy if exists tour_public_insert on public.tour_requests;
create policy tour_public_insert on public.tour_requests for insert to anon, authenticated with check (status = 'requested');
drop policy if exists tour_staff_read on public.tour_requests;
create policy tour_staff_read on public.tour_requests for select to authenticated using ((select public.is_staff(array['admin','manager'])));
drop policy if exists tour_staff_update on public.tour_requests;
create policy tour_staff_update on public.tour_requests for update to authenticated using ((select public.is_staff(array['admin','manager']))) with check ((select public.is_staff(array['admin','manager'])));

revoke all on public.tour_slot_rules, public.tour_blackouts from anon, authenticated;
grant select on public.tour_slot_rules, public.tour_blackouts to authenticated;
grant insert, update, delete on public.tour_slot_rules, public.tour_blackouts to authenticated;
drop policy if exists tour_rules_staff_read on public.tour_slot_rules;
create policy tour_rules_staff_read on public.tour_slot_rules for select to authenticated using ((select public.is_staff(array['admin','manager'])));
drop policy if exists tour_rules_admin_write on public.tour_slot_rules;
create policy tour_rules_admin_write on public.tour_slot_rules for all to authenticated using ((select public.is_staff(array['admin']))) with check ((select public.is_staff(array['admin'])));
drop policy if exists tour_blackouts_staff_read on public.tour_blackouts;
create policy tour_blackouts_staff_read on public.tour_blackouts for select to authenticated using ((select public.is_staff(array['admin','manager'])));
drop policy if exists tour_blackouts_staff_write on public.tour_blackouts;
create policy tour_blackouts_staff_write on public.tour_blackouts for all to authenticated using ((select public.is_staff(array['admin','manager']))) with check ((select public.is_staff(array['admin','manager'])));
