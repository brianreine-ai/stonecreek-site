-- Maintenance log: costs, invoice files and amount text are owner-only (Brian's own login), not just admin.
-- Staff (admin, manager, maintenance, finance) keep: date, vendor, building, unit, work done, invoice number, source label, equipment register.
create or replace function public.is_owner() returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(
    auth.uid() = '5654860c-1ff1-4379-92ea-543f24176b29'::uuid
    and exists (select 1 from auth.users u
                where u.id = auth.uid()
                  and lower(u.email) = 'brian@stonecreekapartmentsslidell.com'
                  and lower(u.email) = lower(coalesce(auth.jwt() ->> 'email', ''))),
    false)
$$;
revoke all on function public.is_owner() from public, anon;
grant execute on function public.is_owner() to authenticated;

create table public.maintenance_costs (
  maintenance_log_id uuid primary key references public.maintenance_log(id) on delete cascade,
  cost numeric(12,2) check (cost is null or cost >= 0),
  cost_basis text check (char_length(cost_basis) <= 300),
  full_title text check (char_length(full_title) <= 400),
  full_description text check (char_length(full_description) <= 6000),
  full_source text check (char_length(full_source) <= 600),
  updated_at timestamptz not null default now()
);
create table public.equipment_private (
  equipment_id uuid primary key references public.equipment_register(id) on delete cascade,
  full_details text check (char_length(full_details) <= 2500),
  updated_at timestamptz not null default now()
);
-- 1. copy the originals into the owner-only tables
insert into public.maintenance_costs (maintenance_log_id, cost, cost_basis, full_title, full_description, full_source)
select id, cost, cost_basis,
  case when title ~ '\$' then title end, case when description ~ '(\$|[0-9]\.[0-9]{2}\s*$)' or description ~ 'Invoices:.*[0-9]\.[0-9]{2}' then description end, case when source ~ '\$' then source end
from public.maintenance_log
where cost is not null or cost_basis is not null or title ~ '\$' or source ~ '\$' or description ~ '\$' or description ~ '[0-9]\.[0-9]{2}\s*$' or description ~ 'Invoices:.*[0-9]\.[0-9]{2}';
insert into public.equipment_private (equipment_id, full_details)
select id, details from public.equipment_register where details ~ '\$';
-- 2. scrub the staff-visible text
update public.maintenance_log set description = btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(regexp_replace(description,
  '\s+[0-9]+\.[0-9]{2}\s*$', ''),
  '(Invoices:.*?),\s*[0-9]*\.[0-9]{2}(?=[,.])', '\1', 'g'),
  '\s*Total \$[0-9,.]+ with tax\.', ''),
  ' \((invoice|total) \$[0-9,.]+\)', ''),
  ' \(\$[0-9,.]+\)', ''),
  '\(total \$[0-9,.]+\) ', ''),
  'List of air handlers needing replacement \(refrigerant leaks; Ducane coils unavailable\), estimate \$[0-9,]+ per unit\. Also 920 evaporator coil est\. \$[0-9,]+\.', 'List of air handlers needing replacement (refrigerant leaks; Ducane coils unavailable), plus a 920 evaporator coil.'),
  'Estimate to replace evaporator coil \(\$[0-9,]+\); full system replacement recommended at \$[0-9,]+\.', 'Estimate to replace evaporator coil; full system replacement also recommended.'))
where description ~ '\$' or description ~ '[0-9]\.[0-9]{2}\s*$' or description ~ 'Invoices:.*[0-9]\.[0-9]{2}';
update public.maintenance_log set description = replace(description, 'Invoice: New 2 ton evaporator coil (invoice $1,200 parts and labor; QuickBooks bill $1,269).', 'Invoice: New 2 ton evaporator coil.') where description like '%$1,269%';
update public.maintenance_log set description = replace(description, 'Invoice: Coil $1,240 plus refrigerant $210.', 'Invoice: Coil plus refrigerant.') where description like '%refrigerant $210%';
update public.maintenance_log set description = replace(description, 'Monthly total of', 'Monthly roll-up of') where description like 'Monthly total of%';
update public.equipment_register set details = 'New 2 ton evaporator coil.' where details like '%$1,269%';
update public.equipment_register set details = 'Coil plus refrigerant.' where details like 'Coil $1,240 plus refrigerant $210.%';
-- 3. drop the dollar columns from the staff-visible tables
drop trigger maintenance_log_guard on public.maintenance_log;
drop trigger equipment_register_guard on public.equipment_register;
alter table public.maintenance_log drop column cost, drop column cost_basis;
alter table public.equipment_register drop column cost;
-- 4. guards for the staff-visible tables: sensitive numbers and dollar amounts are rejected
create or replace function public.maint_guard() returns trigger language plpgsql set search_path = '' as $$
declare t text;
begin
  if tg_table_name = 'maintenance_log' then
    t := concat_ws(' | ', new.building, new.unit_label, new.title, new.description, new.invoice_no, new.source);
  else
    t := concat_ws(' | ', new.building, new.unit_label, new.details, new.source);
  end if;
  if public.looks_sensitive(t) then
    raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
  end if;
  if t ~ '\$\s*[0-9]' then
    raise exception 'Dollar amounts are not allowed in this field. Rejected.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.maint_guard() from public, anon, authenticated;
create trigger maintenance_log_guard before insert or update on public.maintenance_log for each row execute function public.maint_guard();
create trigger equipment_register_guard before insert or update on public.equipment_register for each row execute function public.maint_guard();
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
-- 5. owner-only tables
alter table public.maintenance_costs enable row level security;
alter table public.equipment_private enable row level security;
revoke all on public.maintenance_costs, public.equipment_private from anon, authenticated;
grant select, insert, update, delete on public.maintenance_costs, public.equipment_private to authenticated;
create policy mcost_owner on public.maintenance_costs for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
create policy epriv_owner on public.equipment_private for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
create trigger maintenance_costs_updated before update on public.maintenance_costs for each row execute function public.set_updated_at();
create trigger equipment_private_updated before update on public.equipment_private for each row execute function public.set_updated_at();
-- 6. invoice files and their rows: owner-only for maintenance-log files; plant/property log files unchanged
drop policy lattach_read on public.log_attachments;
drop policy lattach_insert on public.log_attachments;
drop policy lattach_delete on public.log_attachments;
create policy lattach_read on public.log_attachments for select to authenticated using (
  (select public.is_owner()) or (maintenance_log_id is null and (select public.is_staff(array['admin','manager','maintenance','finance']))));
create policy lattach_insert on public.log_attachments for insert to authenticated with check (
  (select public.is_owner()) or (maintenance_log_id is null and (select public.is_staff(array['admin','manager','maintenance']))));
create policy lattach_delete on public.log_attachments for delete to authenticated using (
  (select public.is_owner()) or (maintenance_log_id is null and (select public.is_staff(array['admin','manager','maintenance']))));
drop policy logfiles_read on storage.objects;
drop policy logfiles_insert on storage.objects;
drop policy logfiles_delete on storage.objects;
create policy logfiles_read on storage.objects for select to authenticated using (bucket_id = 'log-files' and (
  (select public.is_owner()) or (name not like 'maint/%' and (select public.is_staff(array['admin','manager','maintenance','finance'])))));
create policy logfiles_insert on storage.objects for insert to authenticated with check (bucket_id = 'log-files' and (
  (select public.is_owner()) or (name not like 'maint/%' and (select public.is_staff(array['admin','manager','maintenance'])))));
create policy logfiles_delete on storage.objects for delete to authenticated using (bucket_id = 'log-files' and (
  (select public.is_owner()) or (name not like 'maint/%' and (select public.is_staff(array['admin','manager','maintenance'])))));
