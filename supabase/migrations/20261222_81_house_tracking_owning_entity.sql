-- 20261222_81_house_tracking_owning_entity (preview / stage1, Dec 22 2026)
-- Brian approved Dec 22, 2026: track the rental houses on the Stone Creek site.
-- Additive only: adds properties.owning_entity + properties.rent_payout_note (no bank account numbers),
-- records the signed 56327 Frank Pichon lease, sets 110 Sawmill Creek Rd asking rent to $2,000 (still vacant).
-- Does NOT add 4718 Loyola Dr (Baton Rouge stays out of Stone Creek). Deletes nothing.

alter table public.properties add column if not exists owning_entity text;
alter table public.properties add column if not exists rent_payout_note text;
comment on column public.properties.owning_entity is 'Owner of the property (e.g. Cypress Developers LLC, Colette Reine). Never store bank account numbers here.';
comment on column public.properties.rent_payout_note is 'Short note on where rent/deposits are paid. Never store bank account numbers here.';

update public.properties set owning_entity = 'Cypress Developers LLC'
 where code in ('stone-creek', 'sawmill-rd', 'frank-pichon', '606-cold-water-creek') and owning_entity is distinct from 'Cypress Developers LLC';
update public.properties set owning_entity = 'Colette Reine'
 where code = 'sugarmill' and owning_entity is distinct from 'Colette Reine';

update public.properties set rent_payout_note = 'Rent paid to Cypress Developers LLC'
 where code in ('stone-creek', 'sawmill-rd', 'frank-pichon', '606-cold-water-creek') and rent_payout_note is null;
update public.properties set rent_payout_note = 'Rent and deposit go to Colette Reine''s personal account'
 where code = 'sugarmill' and rent_payout_note is null;

-- 56327 Frank Pichon Rd: signed C21 residential lease (tenants signed Dec 15, 2026), term Dec 26, 2026 - Dec 31, 2027,
-- $1,600/mo, $1,600 security deposit, $309.87 prorated December rent, lessor Cypress Developers LLC.
update public.units u set status = 'occupied', market_rent = 1600.00,
       notes = coalesce(u.notes || ' | ', '') || 'Leased: signed C21 lease 12/15/2026, move-in 12/26/2026, $1,600/mo (updated 12/22/2026)'
  from public.properties p
 where p.id = u.property_id and p.code = 'frank-pichon'
   and not exists (select 1 from public.leases l where l.unit_id = u.id);

insert into public.residents (full_name, property_id)
select v.n, p.id from public.properties p, (values ('Erickson, Bryce'), ('Cartwright, Kaden')) v(n)
 where p.code = 'frank-pichon'
   and not exists (select 1 from public.residents r where r.property_id = p.id and r.full_name = v.n);

insert into public.leases (unit_id, property_id, start_date, end_date, lease_rent, deposit_held, is_current, notes)
select u.id, p.id, date '2026-12-26', date '2027-12-31', 1600.00, 1600.00, true,
       'Signed C21 residential lease 12/15/2026 (Bryce Erickson and Kaden Cartwright). Move-in / walk-through 12/26/2026. Rent $1,600/mo, security deposit $1,600, prorated December rent $309.87. Rent paid to Cypress Developers LLC; Gwen Michon (C21) collecting the initial funds (receipt not yet confirmed).'
  from public.units u join public.properties p on p.id = u.property_id
 where p.code = 'frank-pichon'
   and not exists (select 1 from public.leases l where l.unit_id = u.id);

insert into public.lease_residents (lease_id, resident_id, role)
select l.id, r.id, case when r.full_name = 'Erickson, Bryce' then 'primary' else 'co_tenant' end
  from public.leases l
  join public.properties p on p.id = l.property_id and p.code = 'frank-pichon'
  join public.residents r on r.property_id = p.id and r.full_name in ('Erickson, Bryce', 'Cartwright, Kaden')
 where not exists (select 1 from public.lease_residents lr where lr.lease_id = l.id and lr.resident_id = r.id);

update public.properties set notes = coalesce(notes || ' | ', '') || 'Leased: signed C21 lease 12/15/2026 (Erickson / Cartwright), term 12/26/2026-12/31/2027, $1,600/mo.',
       city = coalesce(city, 'Slidell'), zip = coalesce(zip, '70458')
 where code = 'frank-pichon' and coalesce(notes, '') not like '%signed C21 lease 12/15/2026%';

-- 110 Sawmill Creek Rd: asking $2,000/mo, still vacant (mark rented once it leases).
update public.units u set market_rent = 2000.00
  from public.properties p
 where p.id = u.property_id and p.code = 'sawmill-rd' and u.market_rent is distinct from 2000.00;
