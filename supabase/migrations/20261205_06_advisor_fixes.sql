-- Stage 3 advisor fixes (Dec 5, 2026)
create index leases_unit_property_idx on public.leases(unit_id, property_id);
-- Note: authenticated_security_definer_function_executable warnings for is_staff, staff_role, staff_directory,
-- tenant_account, tenant_me, tenant_requests and tenant_submit_request are by design: each one filters on
-- auth.uid() inside and returns only the caller's own role / own tenant data (or nothing).
