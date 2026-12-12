-- Plant log + property log (staff-only). Same RLS pattern as work_orders.
create table public.plant_log (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  area text check (char_length(area) <= 200),
  plant_kind text not null default 'other' check (plant_kind in ('tree','shrub','flower_bed','lawn','other')),
  plant_type text not null check (char_length(plant_type) between 1 and 200),
  quantity integer check (quantity is null or quantity >= 0),
  date_planted date,
  service_date date,
  service_type text check (service_type in ('planting','trimming','pruning','treatment','mowing','removal','cleanup','other')),
  notes text check (char_length(notes) <= 4000),
  vendor_id uuid references public.vendors(id),
  cost numeric(10,2) check (cost is null or cost >= 0),
  cost_basis text check (char_length(cost_basis) <= 300),
  status text not null default 'done' check (status in ('open','scheduled','in_progress','on_hold','considering','done','cancelled','info')),
  work_order_id uuid references public.work_orders(id),
  source text check (char_length(source) <= 500),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.property_log (
  id uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id),
  building text check (char_length(building) <= 200),
  category text not null default 'other' check (category in ('sidewalks_paving','fire_safety','roof','water_backflow','pest','gutters_drainage','fence','hvac','amenities','inspection','other')),
  entry_type text not null default 'repair' check (entry_type in ('repair','inspection','upkeep','quote','notice','planned','other')),
  entry_date date,
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 6000),
  vendor_id uuid references public.vendors(id),
  cost numeric(12,2) check (cost is null or cost >= 0),
  cost_basis text check (char_length(cost_basis) <= 300),
  status text not null default 'done' check (status in ('open','scheduled','in_progress','on_hold','considering','done','cancelled','info')),
  work_order_id uuid references public.work_orders(id),
  source text check (char_length(source) <= 500),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.log_attachments (
  id uuid primary key default gen_random_uuid(),
  plant_log_id uuid references public.plant_log(id) on delete cascade,
  property_log_id uuid references public.property_log(id) on delete cascade,
  storage_path text not null unique check (char_length(storage_path) <= 400),
  file_name text not null check (char_length(file_name) <= 200),
  content_type text,
  size_bytes bigint,
  kind text not null default 'document' check (kind in ('photo','document')),
  uploaded_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  check ((plant_log_id is not null)::int + (property_log_id is not null)::int = 1)
);
create index on public.plant_log (property_id, service_date desc);
create index on public.property_log (property_id, entry_date desc);
create index on public.log_attachments (plant_log_id);
create index on public.log_attachments (property_log_id);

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
  else
    if public.looks_sensitive(new.file_name) then
      raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.log_guard() from public, anon, authenticated;
create trigger plant_log_guard before insert or update on public.plant_log for each row execute function public.log_guard();
create trigger property_log_guard before insert or update on public.property_log for each row execute function public.log_guard();
create trigger log_attachments_guard before insert or update on public.log_attachments for each row execute function public.log_guard();
create trigger plant_log_updated before update on public.plant_log for each row execute function public.set_updated_at();
create trigger property_log_updated before update on public.property_log for each row execute function public.set_updated_at();

alter table public.plant_log enable row level security;
alter table public.property_log enable row level security;
alter table public.log_attachments enable row level security;
revoke all on public.plant_log, public.property_log, public.log_attachments from anon, authenticated;
grant select, delete on public.plant_log, public.property_log, public.log_attachments to authenticated;
grant insert (property_id, area, plant_kind, plant_type, quantity, date_planted, service_date, service_type, notes, vendor_id, cost, cost_basis, status, work_order_id, source) on public.plant_log to authenticated;
grant update (property_id, area, plant_kind, plant_type, quantity, date_planted, service_date, service_type, notes, vendor_id, cost, cost_basis, status, work_order_id, source) on public.plant_log to authenticated;
grant insert (property_id, building, category, entry_type, entry_date, title, description, vendor_id, cost, cost_basis, status, work_order_id, source) on public.property_log to authenticated;
grant update (property_id, building, category, entry_type, entry_date, title, description, vendor_id, cost, cost_basis, status, work_order_id, source) on public.property_log to authenticated;
grant insert (plant_log_id, property_log_id, storage_path, file_name, content_type, size_bytes, kind) on public.log_attachments to authenticated;

create policy plog_read on public.plant_log for select to authenticated using ((select public.is_staff(array['admin','manager','maintenance','finance'])));
create policy plog_insert on public.plant_log for insert to authenticated with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy plog_update on public.plant_log for update to authenticated using ((select public.is_staff(array['admin','manager','maintenance']))) with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy plog_delete on public.plant_log for delete to authenticated using ((select public.is_staff(array['admin'])));
create policy prlog_read on public.property_log for select to authenticated using ((select public.is_staff(array['admin','manager','maintenance','finance'])));
create policy prlog_insert on public.property_log for insert to authenticated with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy prlog_update on public.property_log for update to authenticated using ((select public.is_staff(array['admin','manager','maintenance']))) with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy prlog_delete on public.property_log for delete to authenticated using ((select public.is_staff(array['admin'])));
create policy lattach_read on public.log_attachments for select to authenticated using ((select public.is_staff(array['admin','manager','maintenance','finance'])));
create policy lattach_insert on public.log_attachments for insert to authenticated with check ((select public.is_staff(array['admin','manager','maintenance'])));
create policy lattach_delete on public.log_attachments for delete to authenticated using ((select public.is_staff(array['admin','manager','maintenance'])));

-- private bucket for photos and attachments
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('log-files','log-files',false, 26214400, array['application/pdf','image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;
create policy logfiles_read on storage.objects for select to authenticated using (bucket_id = 'log-files' and (select public.is_staff(array['admin','manager','maintenance','finance'])));
create policy logfiles_insert on storage.objects for insert to authenticated with check (bucket_id = 'log-files' and (select public.is_staff(array['admin','manager','maintenance'])));
create policy logfiles_delete on storage.objects for delete to authenticated using (bucket_id = 'log-files' and (select public.is_staff(array['admin','manager','maintenance'])));
