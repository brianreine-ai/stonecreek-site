-- Stage 3a (Dec 5, 2026): multi-property support.
-- Every unit, lease, repair request and application belongs to a property.
-- Stone Creek is the only property with data loaded; the other PropertyBoss properties
-- (Sugarmill, Frank Pichon, Sawmill Rd, 606 Cold Water Creek) exist as empty shells.

create table public.properties (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique check (code ~ '^[a-z0-9-]{2,40}$'),
  name        text not null check (char_length(name) between 2 and 120),
  address     text,
  city        text,
  state       text,
  zip         text,
  office_phone text,
  office_email text,
  pb_name     text,             -- name as it appears in PropertyBoss
  active      boolean not null default true,
  sort_order  integer not null default 100,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create trigger properties_updated before update on public.properties for each row execute function public.set_updated_at();

insert into public.properties (code, name, address, city, state, zip, office_phone, office_email, pb_name, sort_order) values
 ('stone-creek', 'Stone Creek Apartments', '400 Joseph St', 'Slidell', 'LA', '70458', '(985) 781-0149', 'rent@stonecreekapartmentsslidell.com', 'Stone Creek', 1),
 ('sugarmill', 'Sugarmill', null, null, 'LA', null, null, null, 'Sugarmill', 2),
 ('frank-pichon', 'Frank Pichon', null, null, 'LA', null, null, null, 'Frank Pichon', 3),
 ('sawmill-rd', 'Sawmill Rd', null, null, 'LA', null, null, null, 'Sawmill Rd', 4),
 ('606-cold-water-creek', '606 Cold Water Creek', '606 Cold Water Creek', null, 'LA', null, null, null, '606 Cold Water Creek', 5);

-- default property for rows created by the public forms (Stone Creek until each site sends its own)
create or replace function public.default_property_id()
returns uuid language sql stable set search_path = '' as $$
  select id from public.properties where code = 'stone-creek'
$$;

-- units
alter table public.units add column property_id uuid references public.properties(id);
update public.units set property_id = public.default_property_id() where property_id is null;
alter table public.units alter column property_id set not null;
alter table public.units drop constraint units_building_unit_number_key;
alter table public.units add constraint units_property_building_unit_key unique (property_id, building, unit_number);
alter table public.units add constraint units_id_property_key unique (id, property_id);
create index units_property_idx on public.units(property_id);

-- leases: property must match the unit's property (composite FK)
alter table public.leases add column property_id uuid;
update public.leases l set property_id = u.property_id from public.units u where u.id = l.unit_id;
alter table public.leases alter column property_id set not null;
alter table public.leases add constraint leases_unit_property_fkey foreign key (unit_id, property_id) references public.units(id, property_id) on update cascade;
create index leases_property_idx on public.leases(property_id);

-- residents: optional home property (handy for search); leases are the source of truth
alter table public.residents add column property_id uuid references public.properties(id);
update public.residents r set property_id = public.default_property_id() where property_id is null;
create index residents_property_idx on public.residents(property_id);

-- maintenance requests + applications
alter table public.maintenance_requests add column property_id uuid references public.properties(id) default public.default_property_id();
update public.maintenance_requests set property_id = public.default_property_id() where property_id is null;
alter table public.maintenance_requests alter column property_id set not null;
alter table public.maintenance_requests add column unit_id uuid references public.units(id) on delete set null;
create index maint_property_idx on public.maintenance_requests(property_id);
create index maint_unit_id_idx on public.maintenance_requests(unit_id);

alter table public.applications add column property_id uuid references public.properties(id) default public.default_property_id();
update public.applications set property_id = public.default_property_id() where property_id is null;
alter table public.applications alter column property_id set not null;
create index applications_property_idx on public.applications(property_id);

-- Match typed unit text ("402-05", "402 05", "1012", "B10-1012") to a Stone Creek unit. Null when unsure.
create or replace function public.match_unit(p_property uuid, p_text text)
returns uuid language plpgsql stable set search_path = '' as $$
declare t text := upper(regexp_replace(coalesce(p_text,''), '\s+', ' ', 'g')); m text[]; hit uuid; n int;
begin
  m := regexp_match(t, '^\D*(\d{3})\s*[- /#]\s*0*(\d{1,2})\D*$');           -- 402-05
  if m is not null then
    select id into hit from public.units where property_id = p_property
      and building ~ ('^' || m[1] || ' ') and unit_number = lpad(m[2], 2, '0');
    if hit is not null then return hit; end if;
  end if;
  m := regexp_match(t, '(\d{3,4})\D*$');                                     -- 1012, 724
  if m is not null then
    select count(*), min(id::text)::uuid into n, hit from public.units where property_id = p_property and unit_number = m[1];
    if n = 1 then return hit; end if;
  end if;
  return null;
end $$;

create or replace function public.maint_set_unit()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.unit_id is null and new.unit is not null then
    new.unit_id := public.match_unit(new.property_id, new.unit);
  end if;
  return new;
end $$;
create trigger maint_set_unit_trg before insert on public.maintenance_requests for each row execute function public.maint_set_unit();
revoke execute on function public.maint_set_unit() from public, anon, authenticated;
revoke execute on function public.match_unit(uuid, text) from public, anon;
grant execute on function public.match_unit(uuid, text) to authenticated;

-- RLS: staff read; admin edits
alter table public.properties enable row level security;
create policy properties_staff_read on public.properties for select to authenticated
  using ((select public.is_staff(array['admin','manager','finance','maintenance'])));
create policy properties_admin_update on public.properties for update to authenticated
  using ((select public.is_staff(array['admin']))) with check ((select public.is_staff(array['admin'])));
revoke all on public.properties from anon, authenticated;
grant select on public.properties to authenticated;
grant update (name, address, city, state, zip, office_phone, office_email, active, sort_order, notes) on public.properties to authenticated;

-- staff can now set unit_id on a request (link to the right unit)
grant update (unit_id) on public.maintenance_requests to authenticated;

-- rent_roll view gains property columns (recreated; same security_invoker)
drop view public.rent_roll;
create view public.rent_roll with (security_invoker = true) as
select u.id as unit_id, u.property_id, p.name as property_name, u.building, u.unit_number, u.floor_plan,
       coalesce(u.sq_ft, u.sq_ft_listing) as sq_ft, u.sq_ft as sq_ft_printed,
       u.bedrooms, u.bathrooms, u.floor_level, u.market_rent, u.status,
       l.id as lease_id, l.start_date, l.end_date, l.lease_rent, l.deposit_held, l.balance, l.balance_as_of,
       (select r.full_name from public.lease_residents lr join public.residents r on r.id = lr.resident_id
          where lr.lease_id = l.id and lr.role = 'primary' limit 1) as primary_resident,
       (select string_agg(r.full_name, '; ' order by r.full_name) from public.lease_residents lr join public.residents r on r.id = lr.resident_id
          where lr.lease_id = l.id and lr.role = 'co_tenant') as co_tenant,
       trim(both ' ' from concat_ws(' | ', u.notes, l.notes)) as notes,
       ds.name as source_name, ds.as_of as source_as_of
from public.units u
join public.properties p on p.id = u.property_id
left join public.leases l on l.unit_id = u.id and l.is_current
left join public.data_sources ds on ds.id = coalesce(l.source_id, u.source_id);
revoke all on public.rent_roll from anon, authenticated;
grant select on public.rent_roll to authenticated;
