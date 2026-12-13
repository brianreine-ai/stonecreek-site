-- Dec 13 PropertyBoss batch: owner-only kinds in the trigger, newest rent roll applied to leases, rent collection reads A152 (month) and A510 (aging)
create or replace function public.pb_reports_force_owner() returns trigger language plpgsql set search_path = '' as $f$
begin
  if new.kind in ('gl','trial_balance','bills','vendors','checks','bank_deposits','income_statement','budget','balance_sheet','cash_flow','owner_statement','journal','unknown',
                  'collections_activity','activity_consolidation','autopost_log','deposit_activity') then
    new.audience := 'owner';
  end if;
  return new;
end $f$;

-- newest A410 wins: lease rent, deposits, balance, dates; a unit the rent roll calls vacant loses its current lease flag (history kept)
create or replace function public.pb_apply_rent_roll(p_property uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $f$
declare rep record; n_upd int := 0; n_vac int := 0; n_occ int := 0; n_mkt int := 0; n_review int := 0; n int;
begin
  select p.* into rep from public.pb_reports p where p.kind = 'rent_roll' and p.status = 'parsed' and (p_property is null or p.property_id = p_property)
    order by p.as_of desc, p.printed_on desc nulls last, p.file_name desc limit 1;
  if rep.id is null then return jsonb_build_object('error', 'no rent roll loaded'); end if;
  update public.leases l set lease_rent = (r.data->>'lease_rent')::numeric, deposit_held = coalesce((r.data->>'deposits_held')::numeric, 0), balance = coalesce((r.data->>'balance')::numeric, 0),
         balance_as_of = rep.as_of, end_date = coalesce((r.data->>'lease_end')::date, l.end_date), source_id = rep.id, updated_at = now()
  from public.pb_report_rows r
  where r.report_id = rep.id and r.kind = 'rent_roll' and not coalesce((r.data->>'vacant')::boolean, false) and l.unit_id = r.unit_id and l.is_current
    and l.start_date is not distinct from (r.data->>'lease_start')::date
    and (l.lease_rent is distinct from (r.data->>'lease_rent')::numeric or l.deposit_held is distinct from coalesce((r.data->>'deposits_held')::numeric, 0)
         or l.balance is distinct from coalesce((r.data->>'balance')::numeric, 0) or l.balance_as_of is distinct from rep.as_of or l.end_date is distinct from (r.data->>'lease_end')::date);
  get diagnostics n = row_count; n_upd := n;
  select count(*) into n_review from public.pb_report_rows r join public.leases l on l.unit_id = r.unit_id and l.is_current
    where r.report_id = rep.id and r.kind = 'rent_roll' and not coalesce((r.data->>'vacant')::boolean, false) and l.start_date is distinct from (r.data->>'lease_start')::date;
  update public.leases l set is_current = false, updated_at = now()
  from public.pb_report_rows r where r.report_id = rep.id and r.kind = 'rent_roll' and coalesce((r.data->>'vacant')::boolean, false) and l.unit_id = r.unit_id and l.is_current;
  get diagnostics n = row_count; n_vac := n;
  update public.units u set status = case when coalesce((r.data->>'vacant')::boolean, false) then 'vacant' else 'occupied' end, updated_at = now()
  from public.pb_report_rows r where r.report_id = rep.id and r.kind = 'rent_roll' and u.id = r.unit_id
    and u.status is distinct from case when coalesce((r.data->>'vacant')::boolean, false) then 'vacant' else 'occupied' end;
  get diagnostics n = row_count; n_occ := n;
  update public.units u set market_rent = (r.data->>'market_rent')::numeric, updated_at = now()
  from public.pb_report_rows r where r.report_id = rep.id and r.kind = 'rent_roll' and u.id = r.unit_id and (r.data->>'market_rent') is not null
    and u.market_rent is distinct from (r.data->>'market_rent')::numeric;
  get diagnostics n = row_count; n_mkt := n;
  return jsonb_build_object('report', rep.file_name, 'as_of', rep.as_of, 'leases_updated', n_upd, 'leases_ended', n_vac, 'unit_status_changed', n_occ, 'market_rent_changed', n_mkt, 'start_date_differs_review', n_review);
end $f$;
revoke all on function public.pb_apply_rent_roll(uuid) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.rent_collection(p_property uuid, p_month date DEFAULT NULL::date, p_fee_mode text DEFAULT 'system'::text, p_lease_fee_day integer DEFAULT 4)
 RETURNS TABLE(unit_id uuid, lease_id uuid, building text, unit_number text, unit text, primary_resident text, lease_rent numeric, rent_due numeric, paid numeric, unpaid numeric, balance numeric, balance_as_of date, basis text, due_date date, fee_from date, days_late integer, late_fee_charged numeric, late_fee_due numeric, fee_amount numeric, aging_current numeric, aging_30 numeric, aging_60 numeric, aging_90 numeric, aging_90plus numeric, aging_total numeric, aging_as_of date, aging_source text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_m date; v_today date; v_rule record; v_fee_from date; v_due date; v_ac uuid; v_ac_asof date; v_510 uuid; v_510_asof date;
begin
  if not public.is_staff(array['admin','manager','finance']) then
    raise exception 'staff only' using errcode = '42501';
  end if;
  v_today := (now() at time zone 'America/Chicago')::date;
  v_m := date_trunc('month', coalesce(p_month, v_today))::date;
  select * into v_rule from public.late_fee_rules lfr where lfr.property_id = p_property;
  v_due := v_m + (coalesce(v_rule.rent_due_day, 1) - 1);
  -- newest PropertyBoss account-status report covering this month (A152) and newest delinquents report (A510)
  select p.id, p.as_of into v_ac, v_ac_asof from public.pb_reports p where p.kind = 'lease_account_status' and p.property_id = p_property and p.status = 'parsed'
    and date_trunc('month', p.period_start)::date = v_m order by p.as_of desc, p.printed_on desc nulls last, p.file_name desc limit 1;
  select p.id, p.as_of into v_510, v_510_asof from public.pb_reports p where p.kind = 'delinquents_prepaids' and p.property_id = p_property and p.status = 'parsed'
    order by p.as_of desc, p.printed_on desc nulls last, p.file_name desc limit 1;
  v_fee_from := case when p_fee_mode = 'lease' then v_m + (p_lease_fee_day - 1)
                     else v_m + (coalesce(v_rule.rent_due_day, 1) - 1 + coalesce(v_rule.grace_days, 0)) + 1 end;
  return query
  with cur as (
    select u.id uid, l.id lid, u.building, u.unit_number, l.lease_rent, l.balance, l.balance_as_of, l.start_date
    from public.units u join public.leases l on l.unit_id = u.id and l.is_current
    where u.property_id = p_property and u.status = 'occupied'
  ), led as (
    select c.lid,
      exists (select 1 from public.pb_ledger_items x where x.lease_id = c.lid and x.txn_date >= v_m) has_led,
      (select sum(x.amount) from public.pb_ledger_items x where x.lease_id = c.lid and x.txn_type = 'charge' and x.charge_code = 'RENT' and x.txn_date >= v_m and x.txn_date < v_m + interval '1 month') rent_chg,
      (select -sum(x.amount) from public.pb_ledger_items x where x.lease_id = c.lid and x.txn_type = 'payment' and x.txn_date >= v_m and x.txn_date < v_m + interval '1 month') pay_m,
      (select sum(x.amount) from public.pb_ledger_items x where x.lease_id = c.lid and x.txn_type = 'late_fee' and x.txn_date >= v_m and x.txn_date < v_m + interval '1 month') fee_m,
      (select x.balance_after from public.pb_ledger_items x where x.lease_id = c.lid and x.balance_after is not null order by x.txn_date desc, x.id desc limit 1) led_bal,
      (select x.txn_date from public.pb_ledger_items x where x.lease_id = c.lid and x.balance_after is not null order by x.txn_date desc, x.id desc limit 1) led_bal_date
    from cur c
  ), ac as (
    select c.lid, (r.data->>'payments')::numeric pay, (r.data->>'ending_balance')::numeric endb,
      coalesce((select sum((x->>'current')::numeric) from jsonb_array_elements(coalesce(r.data->'charge_lines', '[]'::jsonb)) x where x->>'name' = 'Rent Due' or x->>'name' ilike '%discount%'), 0) rent_net,
      coalesce((select sum((x->>'current')::numeric) from jsonb_array_elements(coalesce(r.data->'charge_lines', '[]'::jsonb)) x where x->>'name' ilike 'late fee%'), 0) fee
    from cur c join public.pb_report_rows r on r.report_id = v_ac and r.unit_id = c.uid
  ), a5 as (
    select c.lid, coalesce(sum((r.data->>'b30')::numeric), 0) b30, coalesce(sum((r.data->>'b60')::numeric), 0) b60, coalesce(sum((r.data->>'b90')::numeric), 0) b90,
           coalesce(sum((r.data->>'b90plus')::numeric), 0) b90p
    from cur c left join public.pb_report_rows r on r.report_id = v_510 and r.unit_id = c.uid and r.data->>'status' in ('Current Lease', 'Month-to-Month Lease', 'On Notice to Move-Out', 'Pre-Leased')
    where v_510 is not null group by c.lid
  ), ar as (
    select c.lid, s.as_of ar_as_of,
      sum(a.amount_due) filter (where s.as_of - a.txn_date <= 0) b0,
      sum(a.amount_due) filter (where s.as_of - a.txn_date between 1 and 30) b30,
      sum(a.amount_due) filter (where s.as_of - a.txn_date between 31 and 60) b60,
      sum(a.amount_due) filter (where s.as_of - a.txn_date between 61 and 90) b90,
      sum(a.amount_due) filter (where s.as_of - a.txn_date > 90) b90p,
      sum(a.amount_due) tot
    from cur c join public.pb_ar_items a on a.unit_id = c.uid and a.lease_start = c.start_date
    join public.data_sources s on s.id = a.source_id
    group by c.lid, s.as_of
  ), calc as (
    select c.*, (l.has_led or ac.lid is not null) has_led, (ac.lid is not null and not l.has_led) has_ac,
      coalesce(case when l.has_led then l.rent_chg end, case when ac.lid is not null and ac.rent_net > 0 then ac.rent_net end, c.lease_rent) rent_due_v,
      case when l.has_led then coalesce(l.led_bal, c.balance) when ac.lid is not null then ac.endb else c.balance end bal_v,
      case when l.has_led and l.led_bal is not null then l.led_bal_date when ac.lid is not null and not l.has_led then v_ac_asof else c.balance_as_of end bal_date_v,
      case when l.has_led then l.pay_m else -ac.pay end pay_m, case when l.has_led then l.fee_m else ac.fee end fee_m
    from cur c join led l on l.lid = c.lid left join ac on ac.lid = c.lid
  )
  select k.uid, k.lid, k.building, k.unit_number, public.unit_label(k.building, k.unit_number),
    (select rr.full_name from public.lease_residents lr join public.residents rr on rr.id = lr.resident_id where lr.lease_id = k.lid and lr.role = 'primary' limit 1),
    k.lease_rent, k.rent_due_v,
    case when k.has_led then coalesce(k.pay_m, 0) else k.rent_due_v - least(greatest(coalesce(k.bal_v, 0), 0), k.rent_due_v) end,
    least(greatest(coalesce(k.bal_v, 0), 0), k.rent_due_v),
    k.bal_v, k.bal_date_v,
    case when k.has_ac then 'A152 account status' when k.has_led then 'ledger' else 'balance estimate' end,
    v_due, v_fee_from,
    case when least(greatest(coalesce(k.bal_v, 0), 0), k.rent_due_v) > 0 and v_today > v_due then (v_today - v_due) else 0 end,
    case when k.has_led then coalesce(k.fee_m, 0) else null end,
    case when v_rule.id is not null and least(greatest(coalesce(k.bal_v, 0), 0), k.rent_due_v) >= coalesce(v_rule.min_balance, 0.01) and v_today >= v_fee_from and v_m <= v_today
         then greatest(v_rule.amount - case when k.has_led then coalesce(k.fee_m, 0) else 0 end, 0) else 0 end,
    v_rule.amount,
    coalesce(g.bucket_current, case when v_510 is not null then 0 else a2.b0 end),
    coalesce(g.bucket_30, case when v_510 is not null then a5.b30 else a2.b30 end), coalesce(g.bucket_60, case when v_510 is not null then a5.b60 else a2.b60 end),
    coalesce(g.bucket_90, case when v_510 is not null then a5.b90 else a2.b90 end), coalesce(g.bucket_90plus, case when v_510 is not null then a5.b90p else a2.b90p end),
    coalesce(g.total, case when v_510 is not null then a5.b30 + a5.b60 + a5.b90 + a5.b90p else a2.tot end), coalesce(g.as_of, v_510_asof, a2.ar_as_of),
    case when g.id is not null then 'aged receivables' when v_510 is not null then 'A510 delinquents and prepaids' when a2.lid is not null then 'A578 open items' else null end
  from calc k
  left join lateral (select x.* from public.pb_aging x where x.lease_id = k.lid order by x.as_of desc limit 1) g on true
  left join lateral (select y.* from ar y where y.lid = k.lid order by y.ar_as_of desc limit 1) a2 on true
  left join a5 on a5.lid = k.lid
  order by k.bal_v desc nulls last;
end $function$
;
