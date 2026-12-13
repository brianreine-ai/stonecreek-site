-- Owner view (Brian only). Everything here is gated by public.is_owner() (Brian's exact user id + brian@ email + JWT email),
-- NOT by the admin role: Donna and Colette (admins) and Brandie (manager) get nothing from these tables, the RPC or the files.
create table public.owner_items (
  id uuid primary key default gen_random_uuid(),
  section text not null check (section in ('bill','insurance','loan','lease')),
  grp text check (char_length(grp) <= 80),
  title text not null check (char_length(title) between 1 and 300),
  detail text check (char_length(detail) <= 3000),
  amount numeric(14,2),
  amount_kind text check (amount_kind in ('bill','quote','book','premium','assessor','other')),
  due_date date,
  status text check (char_length(status) <= 200),
  have boolean,
  is_quote boolean not null default false,
  source text check (char_length(source) <= 600),
  as_of date,
  file_path text check (char_length(file_path) <= 400),
  sort int not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.owner_decisions (
  id uuid primary key default gen_random_uuid(),
  decided_on date not null default ((now() at time zone 'America/Chicago')::date),
  decision text not null check (char_length(decision) between 1 and 500),
  detail text check (char_length(detail) <= 3000),
  source text check (char_length(source) <= 500),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
alter table public.owner_items enable row level security;
alter table public.owner_decisions enable row level security;
revoke all on public.owner_items, public.owner_decisions from anon, public;
grant select, insert, update, delete on public.owner_items, public.owner_decisions to authenticated;
create policy owner_items_owner on public.owner_items for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));
create policy owner_decisions_owner on public.owner_decisions for all to authenticated using ((select public.is_owner())) with check ((select public.is_owner()));

-- SSN / card guard on what Brian types into the decisions log
create or replace function public.owner_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if public.looks_sensitive(concat_ws(' | ', new.decision, new.detail, new.source)) then
    raise exception 'Sensitive number detected (SSN or card-like). Rejected.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function public.owner_guard() from public, anon, authenticated;
create trigger owner_decisions_guard before insert or update on public.owner_decisions for each row execute function public.owner_guard();

-- Private bucket for owner-only files (tax bills etc.)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('owner-files', 'owner-files', false, 26214400, array['application/pdf','image/jpeg','image/png'])
on conflict (id) do nothing;
create policy owner_files_read on storage.objects for select to authenticated using (bucket_id = 'owner-files' and (select public.is_owner()));
create policy owner_files_write on storage.objects for insert to authenticated with check (bucket_id = 'owner-files' and (select public.is_owner()));
create policy owner_files_update on storage.objects for update to authenticated using (bucket_id = 'owner-files' and (select public.is_owner()));
create policy owner_files_delete on storage.objects for delete to authenticated using (bucket_id = 'owner-files' and (select public.is_owner()));

-- One call that builds the whole owner view. Refuses anyone who is not the owner.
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
        from public.qbo_monthly_income m left join public.data_sources d on d.id = m.source_id where m.qbo_account = 'Rental Income'),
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
