-- Allow occupants (residents who are not on the lease as co-tenants) on a lease.
alter table public.lease_residents drop constraint if exists lease_residents_role_check;
alter table public.lease_residents add constraint lease_residents_role_check check (role = any (array['primary','co_tenant','occupant']));
