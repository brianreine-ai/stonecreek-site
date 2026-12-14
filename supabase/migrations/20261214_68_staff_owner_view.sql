-- 68: staff_owner_view role (Dec 14, 2026). Additive and safe for live: no account gets the role here.
-- Revised 4:07 PM CT (Brian): staff_owner_view = full create/update of operational staff records + READ-ONLY view of
-- owner-only data (no exports); VIEW-ONLY on the website itself: no settings, users/roles, property details,
-- showing schedule settings, charge/late-fee settings, or sign-in links for others.
-- Owner writes, owner/invoice file downloads, and staff user management stay blocked for it.
-- Brian (is_owner) is unchanged. Plain admin/manager do not gain owner view.
-- Accounts are assigned later, only after Brian's go (see staff-owner-view-assign.sql, not applied).

alter table public.staff_roles drop constraint staff_roles_role_check;
alter table public.staff_roles add constraint staff_roles_role_check
  check (role = any (array['admin','manager','finance','maintenance','staff_owner_view']));

-- Stored role staff_owner_view (security definer reads staff_roles directly, no RLS recursion).
create or replace function public.is_staff_owner_view()
 returns boolean language sql stable security definer set search_path to ''
as $$
  select exists (select 1 from public.staff_roles s where s.user_id = auth.uid() and s.role = 'staff_owner_view')
$$;
revoke all on function public.is_staff_owner_view() from public, anon;
grant execute on function public.is_staff_owner_view() to authenticated, service_role;

-- Owner (Brian) OR staff_owner_view. Used on read paths only.
create or replace function public.can_view_owner()
 returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce(public.is_owner(), false) or coalesce(public.is_staff_owner_view(), false)
$$;
revoke all on function public.can_view_owner() from public, anon;
grant execute on function public.can_view_owner() to authenticated, service_role;

-- staff_role() reports staff_owner_view as 'admin', so every staff page and staff RLS check treats it like an admin.
-- Other roles are returned unchanged.
create or replace function public.staff_role()
 returns text language sql stable security definer set search_path to 'public'
as $$
  select case when role = 'staff_owner_view' then 'admin' else role end from public.staff_roles where user_id = auth.uid()
$$;

-- Owner tables whose single ALL policy was owner-only: split so SELECT allows owner view, writes stay is_owner().
drop policy owner_items_owner on public.owner_items;
create policy owner_items_owner_read on public.owner_items for select to authenticated using ((select public.can_view_owner()));
create policy owner_items_owner_insert on public.owner_items for insert to authenticated with check ((select public.is_owner()));
create policy owner_items_owner_update on public.owner_items for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
create policy owner_items_owner_delete on public.owner_items for delete to authenticated using ((select public.is_owner()));

drop policy owner_decisions_owner on public.owner_decisions;
create policy owner_decisions_owner_read on public.owner_decisions for select to authenticated using ((select public.can_view_owner()));
create policy owner_decisions_owner_insert on public.owner_decisions for insert to authenticated with check ((select public.is_owner()));
create policy owner_decisions_owner_update on public.owner_decisions for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
create policy owner_decisions_owner_delete on public.owner_decisions for delete to authenticated using ((select public.is_owner()));

drop policy mcost_owner on public.maintenance_costs;
create policy mcost_owner_read on public.maintenance_costs for select to authenticated using ((select public.can_view_owner()));
create policy mcost_owner_insert on public.maintenance_costs for insert to authenticated with check ((select public.is_owner()));
create policy mcost_owner_update on public.maintenance_costs for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
create policy mcost_owner_delete on public.maintenance_costs for delete to authenticated using ((select public.is_owner()));

drop policy epriv_owner on public.equipment_private;
create policy epriv_owner_read on public.equipment_private for select to authenticated using ((select public.can_view_owner()));
create policy epriv_owner_insert on public.equipment_private for insert to authenticated with check ((select public.is_owner()));
create policy epriv_owner_update on public.equipment_private for update to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
create policy epriv_owner_delete on public.equipment_private for delete to authenticated using ((select public.is_owner()));

-- QuickBooks owner-only figures: read
alter policy qbo_private_owner on public.qbo_account_private using ((select public.can_view_owner()));
alter policy qbo_bills_owner on public.qbo_open_bills using ((select public.can_view_owner()));
alter policy qbo_bal_read on public.qbo_account_balances using ((select public.can_view_owner()) or ((select public.is_staff(array['admin','manager','finance'])) and coalesce(account_type, '') <> 'Bank'));

-- Owner-only PropertyBoss reports (owner audience, incl. *_owner kinds): read
create or replace function public.pb_can_read(p_audience text)
 returns boolean language sql stable security definer set search_path to ''
as $$
  select coalesce(public.can_view_owner() or (p_audience = 'staff' and public.is_staff(array['admin','manager','finance'])), false)
$$;

-- Maintenance invoice attachment list (names only) visible to owner view; writes stay owner-only.
alter policy lattach_read on public.log_attachments using ((select public.can_view_owner()) or ((maintenance_log_id is null) and (select public.is_staff(array['admin','manager','maintenance','finance']))));

-- Files: storage SELECT on owner-files and log-files/maint/ stays is_owner() only, so staff_owner_view cannot download them.

-- owner_dashboard(): readable by owner and staff_owner_view (body otherwise unchanged)
CREATE OR REPLACE FUNCTION public.owner_dashboard()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  today date := (now() at time zone 'America/Chicago')::date;
  out jsonb;
begin
  if not public.can_view_owner() then
    raise exception 'Owner only' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'today', today,
    'occupancy', (select coalesce(jsonb_agg(x order by x->>'sort'), '[]') from (
        select jsonb_build_object('property', p.name, 'sort', lpad(p.sort_order::text, 3, '0'),
          'total', count(r.unit_id), 'occupied', count(*) filter (where r.status = 'occupied'),
          'vacant', count(*) filter (where r.status <> 'occupied'),
          'as_of', max(r.source_as_of), 'source', (array_agg(r.source_name order by r.source_as_of desc nulls last))[1],
          'vacant_units', coalesce(jsonb_agg(jsonb_build_object('building', r.building, 'unit', r.unit_number, 'floor_plan', r.floor_plan, 'market_rent', r.market_rent, 'as_of', r.source_as_of))
                           filter (where r.status <> 'occupied'), '[]')) x
        from public.properties p left join public.rent_roll r on r.property_id = p.id group by p.id, p.name, p.sort_order) q),
    'rent', (select coalesce(jsonb_agg(x), '[]') from (
        select jsonb_build_object('property', property_name, 'scheduled', sum(lease_rent), 'owed', sum(balance) filter (where balance > 0),
          'owed_units', count(*) filter (where balance > 0), 'credits', sum(balance) filter (where balance < 0),
          'as_of', max(balance_as_of), 'source', (array_agg(source_name order by source_as_of desc nulls last))[1]) x
        from public.rent_roll group by property_name) q),
    'delinquent', (select coalesce(jsonb_agg(jsonb_build_object('property', property_name, 'building', building, 'unit', unit_number, 'resident', primary_resident,
          'balance', balance, 'rent', lease_rent, 'as_of', balance_as_of) order by balance desc), '[]') from public.rent_roll where balance > 0),
    'qbo_income', (select coalesce(jsonb_agg(jsonb_build_object('month', m.month, 'amount', m.amount, 'deposits', m.deposit_count, 'source', d.name, 'as_of', d.as_of) order by m.month desc), '[]')
        from public.qbo_monthly_income m left join public.data_sources d on d.id = m.source_id where m.qbo_account = 'Rental Income' and m.property_id = public.default_property_id()),
    'qbo', jsonb_build_object(
        'run', (select to_jsonb(r) from public.qbo_sync_runs r where r.status = 'ok' order by r.id desc limit 1),
        'bank', (select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'balance', p.balance)), '[]') from public.qbo_accounts a join public.qbo_account_private p on p.qbo_id = a.qbo_id where a.name = 'Cypress Acct 4464'),
        'ap_balance', (select p.balance from public.qbo_accounts a join public.qbo_account_private p on p.qbo_id = a.qbo_id where a.acct_num = '20000' limit 1),
        'bills', (select coalesce(jsonb_agg(jsonb_build_object('vendor', b.vendor, 'doc', b.doc_number, 'due', b.due_date, 'balance', b.balance, 'property', pr.name) order by b.due_date, b.vendor), '[]')
                  from public.qbo_open_bills b left join public.properties pr on pr.id = b.property_id)),
    'maint', (select coalesce(jsonb_agg(x), '[]') from (
        select jsonb_build_object('property', coalesce(p.name, ''), 'building', coalesce(nullif(btrim(l.building), ''), 'Not tied to one building'),
          'year', extract(year from l.entry_date)::int, 'category', l.category,
          'n', count(*), 'cost', sum(c.cost) filter (where l.entry_type <> 'quote' and l.status <> 'cancelled'),
          'quotes', count(*) filter (where l.entry_type = 'quote')) x
        from public.maintenance_log l left join public.maintenance_costs c on c.maintenance_log_id = l.id left join public.properties p on p.id = l.property_id
        group by p.name, coalesce(nullif(btrim(l.building), ''), 'Not tied to one building'), extract(year from l.entry_date), l.category) q),
    'maint_latest', (select max(entry_date) from public.maintenance_log),
    'work_orders', (select coalesce(jsonb_agg(jsonb_build_object('wo_no', w.wo_no, 'title', w.title, 'unit', w.unit_label, 'status', w.status, 'priority', w.priority,
          'vendor', v.name, 'scheduled_for', w.scheduled_for, 'created', w.created_at, 'property', p.name) order by w.created_at), '[]')
        from public.work_orders w left join public.vendors v on v.id = w.vendor_id left join public.properties p on p.id = w.property_id
        where w.status not in ('done', 'cancelled')),
    'open_logs', (select coalesce(jsonb_agg(x order by x->>'date' nulls last), '[]') from (
        select jsonb_build_object('kind', 'Property log', 'date', entry_date, 'title', title, 'status', status) x from public.property_log where status in ('open','scheduled','in_progress','on_hold')
        union all
        select jsonb_build_object('kind', 'Maintenance log', 'date', entry_date, 'title', title, 'status', status) from public.maintenance_log where status in ('open','scheduled','in_progress','on_hold')) q),
    'considering', (select coalesce(jsonb_agg(jsonb_build_object('title', title) order by title), '[]') from public.property_log where status = 'considering'),
    'expiring', (select coalesce(jsonb_agg(jsonb_build_object('property', property_name, 'building', building, 'unit', unit_number, 'resident', primary_resident,
          'end_date', end_date, 'rent', lease_rent, 'as_of', source_as_of) order by end_date), '[]')
        from public.rent_roll where status = 'occupied' and end_date between today and today + 90),
    'expired', (select jsonb_build_object('n', count(*), 'as_of', max(source_as_of)) from public.rent_roll where status = 'occupied' and end_date < today),
    'lease_files', (select jsonb_build_object(
          'current_units', count(distinct d.unit_id) filter (where d.kind in ('signed_lease','addendum') and d.file_name !~* 'prior'),
          'any_units', count(distinct d.unit_id) filter (where d.kind in ('signed_lease','addendum')),
          'files', count(*) filter (where d.kind in ('signed_lease','addendum')),
          'sc_units', (select count(*) from public.rent_roll where property_name = 'Stone Creek Apartments'),
          'sc_leased', (select count(*) from public.rent_roll where property_name = 'Stone Creek Apartments' and status = 'occupied'),
          'latest', max(d.uploaded_at))
        from public.lease_documents d),
    'issues', (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'n', n)), '[]') from (select kind, count(*) n from public.data_issues where status = 'open' group by kind) q),
    'items', (select coalesce(jsonb_agg(to_jsonb(i) order by i.section, i.sort, i.due_date nulls last, i.title), '[]') from public.owner_items i),
    'decisions', (select coalesce(jsonb_agg(to_jsonb(d) order by d.decided_on desc, d.created_at desc), '[]') from public.owner_decisions d)
  ) into out;
  return out;
end $function$;

-- No user management for staff_owner_view (restrictive policies are AND-ed with the admin policies)
create policy staff_roles_sov_no_insert on public.staff_roles as restrictive for insert to authenticated
  with check (not (select public.is_staff_owner_view()));
create policy staff_roles_sov_no_update on public.staff_roles as restrictive for update to authenticated
  using (not (select public.is_staff_owner_view())) with check (not (select public.is_staff_owner_view()));
create policy staff_roles_sov_no_delete on public.staff_roles as restrictive for delete to authenticated
  using (not (select public.is_staff_owner_view()));

-- Website settings: view-only for staff_owner_view (restrictive)
create policy properties_sov_no_update on public.properties as restrictive for update to authenticated
  using (not (select public.is_staff_owner_view())) with check (not (select public.is_staff_owner_view()));
create policy late_fee_rules_sov_no_update on public.late_fee_rules as restrictive for update to authenticated
  using (not (select public.is_staff_owner_view())) with check (not (select public.is_staff_owner_view()));
create policy charge_types_sov_no_insert on public.charge_types as restrictive for insert to authenticated
  with check (not (select public.is_staff_owner_view()));
create policy charge_types_sov_no_update on public.charge_types as restrictive for update to authenticated
  using (not (select public.is_staff_owner_view())) with check (not (select public.is_staff_owner_view()));
create policy tour_slot_rules_sov_no_insert on public.tour_slot_rules as restrictive for insert to authenticated
  with check (not (select public.is_staff_owner_view()));
create policy tour_slot_rules_sov_no_update on public.tour_slot_rules as restrictive for update to authenticated
  using (not (select public.is_staff_owner_view())) with check (not (select public.is_staff_owner_view()));
create policy tour_slot_rules_sov_no_delete on public.tour_slot_rules as restrictive for delete to authenticated
  using (not (select public.is_staff_owner_view()));
-- Showing blackout days / holidays: treated as schedule settings (listed as unsure)
create policy tour_blackouts_sov_no_insert on public.tour_blackouts as restrictive for insert to authenticated
  with check (not (select public.is_staff_owner_view()));
create policy tour_blackouts_sov_no_update on public.tour_blackouts as restrictive for update to authenticated
  using (not (select public.is_staff_owner_view())) with check (not (select public.is_staff_owner_view()));
create policy tour_blackouts_sov_no_delete on public.tour_blackouts as restrictive for delete to authenticated
  using (not (select public.is_staff_owner_view()));
-- Tenant portal invites / sign-in links for residents: no invite rows from staff_owner_view
create policy tenant_invites_sov_no_insert on public.tenant_invites as restrictive for insert to authenticated
  with check (not (select public.is_staff_owner_view()));
create policy tenant_invites_sov_no_update on public.tenant_invites as restrictive for update to authenticated
  using (not (select public.is_staff_owner_view())) with check (not (select public.is_staff_owner_view()));
