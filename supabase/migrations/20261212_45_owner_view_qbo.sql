-- Dec 12, 2026: owner view gets a QuickBooks block (book figures: Cypress Acct 4464 book balance, open bills/A/P, last refresh). Owner-only (is_owner()), same as before.
-- Also limits the rent-collected list to Stone Creek (the QuickBooks refresh can now hold other properties).
create or replace function public.owner_dashboard() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'America/Chicago')::date;
  out jsonb;
begin
  if not public.is_owner() then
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
end $$;
revoke all on function public.owner_dashboard() from public, anon;
grant execute on function public.owner_dashboard() to authenticated;
