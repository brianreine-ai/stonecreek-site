-- Maintenance log + equipment register (staff-only). Same RLS pattern as plant_log / property_log.
create table public.maintenance_log (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  building text check (char_length(building) <= 200),
  unit_label text check (char_length(unit_label) <= 200),
  unit_id uuid references public.units(id),
  category text not null default 'general' check (category in ('hvac','water_heater','appliance','plumbing','electrical','roof_gutters','fire_sprinkler','pest','doors_locks_windows','interior','exterior','amenities','general','other')),
  entry_type text not null default 'repair' check (entry_type in ('repair','replacement','install','inspection','service','parts','quote','warranty','other')),
  entry_date date,
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 6000),
  vendor_id uuid references public.vendors(id),
  cost numeric(12,2) check (cost is null or cost >= 0),
  cost_basis text check (char_length(cost_basis) <= 300),
  invoice_no text check (char_length(invoice_no) <= 200),
  status text not null default 'done' check (status in ('open','scheduled','in_progress','on_hold','considering','done','cancelled','info')),
  work_order_id uuid references public.work_orders(id),
  source text check (char_length(source) <= 500),
  source_key text unique check (char_length(source_key) <= 200),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.equipment_register (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  building text check (char_length(building) <= 200),
  unit_label text check (char_length(unit_label) <= 200),
  unit_id uuid references public.units(id),
  equipment_type text not null default 'other' check (equipment_type in ('condenser','air_handler','evaporator_coil','furnace','package_unit','heat_kit','thermostat','water_heater','refrigerator','range','dishwasher','washer','dryer','disposal','microwave','fire_extinguisher','fire_alarm_panel','sprinkler_riser','backflow','fitness_equipment','other')),
  make text check (char_length(make) <= 100),
  model text check (char_length(model) <= 120),
  serial text check (char_length(serial) <= 120),
  details text check (char_length(details) <= 2000),
  installed_on date,
  removed_on date,
  status text not null default 'in_service' check (status in ('in_service','replaced','removed','unknown')),
  vendor_id uuid references public.vendors(id),
  cost numeric(12,2) check (cost is null or cost >= 0),
  maintenance_log_id uuid references public.maintenance_log(id) on delete set null,
  source text check (char_length(source) <= 500),
  source_key text unique check (char_length(source_key) <= 200),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.maintenance_log (property_id, entry_date desc);
create index on public.maintenance_log (unit_label);
create index on public.equipment_register (property_id, unit_label);

alter table public.log_attachments add column maintenance_log_id uuid references public.maintenance_log(id) on delete cascade;
alter table public.log_attachments drop constraint if exists log_attachments_check;
alter table public.log_attachments add constraint log_attachments_one_parent check ((plant_log_id is not null)::int + (property_log_id is not null)::int + (maintenance_log_id is not null)::int = 1);
create index on public.log_attachments (maintenance_log_id);
grant insert (maintenance_log_id) on public.log_attachments to authenticated;

create or replace function public.log_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'plant_log' then
    if public.looks_sensitive(concat_ws(' | ', new.area, new.plant_type, new.notes, new.cost_basis, new.source)) then
      raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
    end if;
  elsif tg_table_name = 'property_log' then
    if public.looks_sensitive(concat_ws(' | ', new.building, new.title, new.description, new.cost_basis, new.source)) then
      raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
    end if;
  elsif tg_table_name = 'maintenance_log' then
    if public.looks_sensitive(concat_ws(' | ', new.building, new.unit_label, new.title, new.description, new.cost_basis, new.invoice_no, new.source)) then
      raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
    end if;
  elsif tg_table_name = 'equipment_register' then
    if public.looks_sensitive(concat_ws(' | ', new.building, new.unit_label, new.details, new.source)) then
      raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
    end if;
  else
    if public.looks_sensitive(new.file_name) then
      raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.log_guard() from public, anon, authenticated;
create trigger maintenance_log_guard before insert or update on public.maintenance_log for each row execute function public.log_guard();
create trigger equipment_register_guard before insert or update on public.equipment_register for each row execute function public.log_guard();
create trigger maintenance_log_updated before update on public.maintenance_log for each row execute function public.set_updated_at();
create trigger equipment_register_updated before update on public.equipment_register for each row execute function public.set_updated_at();

alter table public.maintenance_log enable row level security;
alter table public.equipment_register enable row level security;
revoke all on public.maintenance_log, public.equipment_register from anon, authenticated;
grant select, delete on public.maintenance_log, public.equipment_register to authenticated;
grant insert (property_id, building, unit_label, unit_id, category, entry_type, entry_date, title, description, vendor_id, cost, cost_basis, invoice_no, status, work_order_id, source) on public.maintenance_log to authenticated;
grant update (property_id, building, unit_label, unit_id, category, entry_type, entry_date, title, description, vendor_id, cost, cost_basis, invoice_no, status, work_order_id, source) on public.maintenance_log to authenticated;
grant insert (property_id, building, unit_label, unit_id, equipment_type, make, model, serial, details, installed_on, removed_on, status, vendor_id, cost, maintenance_log_id, source) on public.equipment_register to authenticated;
grant update (property_id, building, unit_label, unit_id, equipment_type, make, model, serial, details, installed_on, removed_on, status, vendor_id, cost, maintenance_log_id, source) on public.equipment_register to authenticated;

create policy mlog_read on public.maintenance_log for select to authenticated using ((select public.is_staff(array['admin','manager','maintenance','finance'])));
create policy mlog_insert on public.maintenance_log for insert to authenticated with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy mlog_update on public.maintenance_log for update to authenticated using ((select public.is_staff(array['admin','manager','maintenance']))) with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy mlog_delete on public.maintenance_log for delete to authenticated using ((select public.is_staff(array['admin'])));
create policy equip_read on public.equipment_register for select to authenticated using ((select public.is_staff(array['admin','manager','maintenance','finance'])));
create policy equip_insert on public.equipment_register for insert to authenticated with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy equip_update on public.equipment_register for update to authenticated using ((select public.is_staff(array['admin','manager','maintenance']))) with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy equip_delete on public.equipment_register for delete to authenticated using ((select public.is_staff(array['admin'])));
