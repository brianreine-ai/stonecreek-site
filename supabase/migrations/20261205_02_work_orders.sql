-- Stage 3b (Dec 5, 2026): vendors + staff work orders (repair requests become work orders).
-- Staff roles admin/manager/maintenance can create and update work orders; only admin deletes.

create table public.vendors (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid references public.properties(id),          -- null = works at every property
  name        text not null check (char_length(name) between 2 and 120),
  trade       text check (char_length(trade) <= 80),
  phone       text check (char_length(phone) <= 30),
  email       text check (email is null or (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 200)),
  notes       text check (char_length(notes) <= 2000),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index vendors_property_idx on public.vendors(property_id);
create trigger vendors_updated before update on public.vendors for each row execute function public.set_updated_at();
insert into public.vendors (name, trade, notes) values ('Glenn Dowell', 'Repairs', 'Gets Stone Creek repair requests (Brian, Dec 2026). Add phone/email when known.');

create sequence public.work_order_no_seq start 7001;

create table public.work_orders (
  id               uuid primary key default gen_random_uuid(),
  wo_no            bigint not null unique default nextval('public.work_order_no_seq'),
  property_id      uuid not null references public.properties(id) default public.default_property_id(),
  unit_id          uuid references public.units(id) on delete set null,
  unit_label       text check (char_length(unit_label) <= 40),   -- typed unit text when unit_id is unknown, or "Grounds"
  request_id       uuid references public.maintenance_requests(id) on delete set null,
  title            text not null check (char_length(btrim(title)) between 3 and 140),
  description      text check (char_length(description) <= 4000),
  category         text not null default 'other' check (category in
                    ('plumbing','electrical','heating_cooling','appliance','doors_locks_windows',
                     'pests','walls_floors_ceilings','smoke_detector','washer_dryer','make_ready','grounds','other')),
  priority         text not null default 'routine' check (priority in ('routine','urgent','emergency')),
  status           text not null default 'open' check (status in ('open','assigned','scheduled','in_progress','on_hold','done','cancelled')),
  assigned_staff   uuid references auth.users(id) on delete set null,
  vendor_id        uuid references public.vendors(id) on delete set null,
  assignee_name    text check (char_length(assignee_name) <= 120),   -- shown name (staff or vendor)
  scheduled_for    timestamptz,
  started_at       timestamptz,
  completed_at     timestamptz,
  labor_cost       numeric(10,2) check (labor_cost is null or labor_cost >= 0),
  parts_cost       numeric(10,2) check (parts_cost is null or parts_cost >= 0),
  total_cost       numeric(10,2) generated always as (coalesce(labor_cost,0) + coalesce(parts_cost,0)) stored,
  bill_to_tenant   boolean not null default false,
  completion_notes text check (char_length(completion_notes) <= 4000),
  created_by       uuid references auth.users(id) on delete set null default auth.uid(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index wo_status_idx on public.work_orders(status, created_at desc);
create index wo_property_idx on public.work_orders(property_id);
create index wo_unit_idx on public.work_orders(unit_id);
create index wo_request_idx on public.work_orders(request_id);
create index wo_vendor_idx on public.work_orders(vendor_id);
create index wo_assigned_idx on public.work_orders(assigned_staff);
create index wo_created_by_idx on public.work_orders(created_by);
create trigger wo_updated before update on public.work_orders for each row execute function public.set_updated_at();

create or replace function public.work_orders_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if public.looks_sensitive(concat_ws(' | ', new.title, new.description, new.completion_notes, new.assignee_name, new.unit_label)) then
    raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
  end if;
  if new.vendor_id is not null and (tg_op = 'INSERT' or new.vendor_id is distinct from old.vendor_id) then
    select v.name into new.assignee_name from public.vendors v where v.id = new.vendor_id;
  elsif new.assigned_staff is not null and (tg_op = 'INSERT' or new.assigned_staff is distinct from old.assigned_staff) then
    select s.display_name into new.assignee_name from public.staff_roles s where s.user_id = new.assigned_staff;
  end if;
  if new.status = 'open' and (new.vendor_id is not null or new.assigned_staff is not null or new.assignee_name is not null) then
    new.status := 'assigned';
  end if;
  if new.status = 'assigned' and new.scheduled_for is not null and (tg_op = 'INSERT' or old.scheduled_for is null) then
    new.status := 'scheduled';
  end if;
  if new.status = 'in_progress' and new.started_at is null then new.started_at := now(); end if;
  if new.status = 'done' and new.completed_at is null then new.completed_at := now(); end if;
  if new.status not in ('done') then new.completed_at := null; end if;
  if new.unit_id is not null and new.unit_label is null then
    select u.building || ' ' || u.unit_number into new.unit_label from public.units u where u.id = new.unit_id;
  end if;
  return new;
end $$;
create trigger wo_guard_trg before insert or update on public.work_orders for each row execute function public.work_orders_guard();

-- keep the tenant-facing repair request in step with its work orders
create or replace function public.work_orders_sync_request()
returns trigger language plpgsql set search_path = '' as $$
declare open_count int; any_done boolean;
begin
  if new.request_id is null then return new; end if;
  select count(*) filter (where status not in ('done','cancelled')), bool_or(status = 'done')
    into open_count, any_done from public.work_orders where request_id = new.request_id;
  if open_count = 0 and any_done then
    update public.maintenance_requests set status = 'done' where id = new.request_id and status <> 'done';
  elsif new.status = 'in_progress' then
    update public.maintenance_requests set status = 'in_progress' where id = new.request_id and status in ('new','seen','scheduled');
  elsif new.status = 'scheduled' then
    update public.maintenance_requests set status = 'scheduled', scheduled_for = coalesce(new.scheduled_for, scheduled_for)
      where id = new.request_id and status in ('new','seen');
  else
    update public.maintenance_requests set status = 'seen' where id = new.request_id and status = 'new';
  end if;
  return new;
end $$;
create trigger wo_sync_request_trg after insert or update of status, scheduled_for on public.work_orders
  for each row execute function public.work_orders_sync_request();
revoke execute on function public.work_orders_guard() from public, anon, authenticated;
revoke execute on function public.work_orders_sync_request() from public, anon, authenticated;

-- activity log + notes accept work orders (and the new entities coming next)
alter table public.activity_log drop constraint activity_log_entity_check;
alter table public.activity_log add constraint activity_log_entity_check check (entity in ('application','maintenance','work_order','data_issue','tenant','charge','payment'));
alter table public.staff_notes drop constraint staff_notes_entity_check;
alter table public.staff_notes add constraint staff_notes_entity_check check (entity in ('application','maintenance','work_order'));

create trigger wo_log_ins after insert on public.work_orders for each row execute function public.log_created('work_order');
create trigger wo_log_upd after update on public.work_orders for each row execute function public.log_status_change('work_order');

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
  if new.entity = 'work_order' and not exists (select 1 from public.work_orders where id = new.entity_id) then
    raise exception 'Unknown work order' using errcode = '23503';
  end if;
  return new;
end $$;

drop policy staff_notes_insert on public.staff_notes;
create policy staff_notes_insert on public.staff_notes for insert to authenticated
  with check (author = (select auth.uid()) and (
     (entity = 'application' and (select public.is_staff(array['admin','manager'])))
  or (entity in ('maintenance','work_order') and (select public.is_staff(array['admin','manager','maintenance'])))));
drop policy staff_notes_read on public.staff_notes;
create policy staff_notes_read on public.staff_notes for select to authenticated
  using ((entity = 'application' and (select public.is_staff(array['admin','manager'])))
      or (entity in ('maintenance','work_order') and (select public.is_staff(array['admin','manager','maintenance']))));

drop policy activity_staff_read on public.activity_log;
create policy activity_staff_read on public.activity_log for select to authenticated
  using ((select public.is_staff(array['admin','manager','maintenance','finance'])));

-- RLS
alter table public.vendors enable row level security;
alter table public.work_orders enable row level security;
create policy vendors_staff_read on public.vendors for select to authenticated
  using ((select public.is_staff(array['admin','manager','maintenance','finance'])));
create policy vendors_staff_insert on public.vendors for insert to authenticated
  with check ((select public.is_staff(array['admin','manager'])));
create policy vendors_staff_update on public.vendors for update to authenticated
  using ((select public.is_staff(array['admin','manager']))) with check ((select public.is_staff(array['admin','manager'])));

create policy wo_staff_read on public.work_orders for select to authenticated
  using ((select public.is_staff(array['admin','manager','maintenance','finance'])));
create policy wo_staff_insert on public.work_orders for insert to authenticated
  with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy wo_staff_update on public.work_orders for update to authenticated
  using ((select public.is_staff(array['admin','manager','maintenance']))) with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy wo_admin_delete on public.work_orders for delete to authenticated
  using ((select public.is_staff(array['admin'])));

revoke all on public.vendors, public.work_orders from anon, authenticated;
grant select on public.vendors, public.work_orders to authenticated;
grant insert (property_id, name, trade, phone, email, notes, active) on public.vendors to authenticated;
grant update (property_id, name, trade, phone, email, notes, active) on public.vendors to authenticated;
grant insert (property_id, unit_id, unit_label, request_id, title, description, category, priority, status,
              assigned_staff, vendor_id, assignee_name, scheduled_for, labor_cost, parts_cost, bill_to_tenant, completion_notes)
  on public.work_orders to authenticated;
grant update (unit_id, unit_label, title, description, category, priority, status, assigned_staff, vendor_id, assignee_name,
              scheduled_for, labor_cost, parts_cost, bill_to_tenant, completion_notes)
  on public.work_orders to authenticated;
grant delete on public.work_orders to authenticated;
grant usage on sequence public.work_order_no_seq to authenticated;

-- staff list for the "assign to" picker (names only; staff callers only)
create or replace function public.staff_directory()
returns table (user_id uuid, display_name text, role text)
language sql stable security definer set search_path = '' as $$
  select s.user_id, s.display_name, s.role from public.staff_roles s
  where public.is_staff(array['admin','manager','maintenance','finance'])
  order by s.display_name
$$;
revoke execute on function public.staff_directory() from public, anon;
grant execute on function public.staff_directory() to authenticated;
