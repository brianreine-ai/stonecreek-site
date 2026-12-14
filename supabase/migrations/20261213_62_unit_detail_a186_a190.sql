-- Batch 12 (Dec 13): unit page history also carries A186 move-out reasons and A190 late payments (staff reports)
CREATE OR REPLACE FUNCTION public.unit_detail(p_unit uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare can_contact boolean; v jsonb; v_lease uuid;
begin
  if not public.is_staff(array['admin','manager','finance']) then
    raise exception 'staff only' using errcode = '42501';
  end if;
  can_contact := public.is_staff(array['admin','manager']);
  select l.id into v_lease from public.leases l where l.unit_id = p_unit and l.is_current limit 1;
  select jsonb_build_object(
    'unit', (select jsonb_build_object('id', u.id, 'label', public.unit_label(u.building, u.unit_number), 'building', u.building, 'unit_number', u.unit_number,
               'property', p.name, 'property_id', p.id, 'floor_plan', u.floor_plan, 'sq_ft', u.sq_ft, 'bedrooms', u.bedrooms, 'bathrooms', u.bathrooms,
               'floor_level', u.floor_level, 'market_rent', u.market_rent, 'status', u.status, 'notes', u.notes)
             from public.units u join public.properties p on p.id = u.property_id where u.id = p_unit),
    'can_contact', can_contact,
    'leases', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'start_date', l.start_date, 'end_date', l.end_date, 'lease_rent', l.lease_rent,
               'deposit_held', l.deposit_held, 'balance', l.balance, 'balance_as_of', l.balance_as_of, 'is_current', l.is_current, 'notes', l.notes,
               'residents', coalesce((select jsonb_agg(jsonb_build_object('name', r.full_name, 'role', lr.role,
                    'phones', case when can_contact then coalesce((select jsonb_agg(c.value order by c.id) from public.resident_contacts c where c.resident_id = r.id and c.kind = 'phone'), '[]'::jsonb) else '[]'::jsonb end,
                    'emails', case when can_contact then coalesce((select jsonb_agg(c.value order by c.id) from public.resident_contacts c where c.resident_id = r.id and c.kind = 'email'), '[]'::jsonb) else '[]'::jsonb end)
                  order by (lr.role <> 'primary'), r.full_name)
                  from public.lease_residents lr join public.residents r on r.id = lr.resident_id where lr.lease_id = l.id), '[]'::jsonb))
             order by l.is_current desc, l.start_date desc nulls last) from public.leases l where l.unit_id = p_unit), '[]'::jsonb),
    'documents', case when can_contact then coalesce((select jsonb_agg(jsonb_build_object('kind', d.kind, 'file_name', d.file_name, 'uploaded_at', d.uploaded_at) order by d.uploaded_at desc)
             from public.lease_documents d where d.unit_id = p_unit), '[]'::jsonb) else null end,
    'ledger', coalesce((select jsonb_agg(jsonb_build_object('date', x.txn_date, 'type', x.txn_type, 'code', x.charge_code, 'description', x.description,
               'amount', x.amount, 'balance_after', x.balance_after, 'lease_start', x.lease_start) order by x.txn_date, x.id)
             from public.pb_ledger_items x where x.unit_id = p_unit), '[]'::jsonb),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('date', x.received_date, 'method', x.method, 'applied_to', x.charge_applied,
               'deposit_number', x.deposit_number, 'amount', x.amount) order by x.received_date desc, x.id)
             from public.pb_receipts x where x.unit_id = p_unit), '[]'::jsonb),
    'open_items', case when exists (select 1 from public.pb_latest_reports lr where lr.kind = 'open_transactions' and lr.audience = 'staff') then
      coalesce((select jsonb_agg(jsonb_build_object('date', rr.data->>'date', 'item', rr.data->>'transaction', 'account', rr.data->>'primary', 'type', rr.data->>'account_type',
               'lease_start', rr.data->>'lease_start', 'amount_due', coalesce((rr.data->>'open_charge')::numeric, (rr.data->>'open_payment')::numeric), 'comments', null,
               'as_of', lr.as_of, 'source', 'Open Transactions (A574)') order by rr.data->>'date', rr.id)
             from public.pb_latest_reports lr join public.pb_report_rows rr on rr.report_id = lr.id
             where lr.kind = 'open_transactions' and lr.audience = 'staff' and rr.unit_id = p_unit), '[]'::jsonb)
    else coalesce((select jsonb_agg(jsonb_build_object('date', x.txn_date, 'item', x.txn_name, 'account', x.account_label, 'type', x.account_type,
               'lease_start', x.lease_start, 'amount_due', x.amount_due, 'comments', x.comments, 'as_of', s.as_of) order by x.txn_date, x.id)
             from public.pb_ar_items x left join public.data_sources s on s.id = x.source_id
             where x.unit_id = p_unit and x.source_id = (select x2.source_id from public.pb_ar_items x2 left join public.data_sources s2 on s2.id = x2.source_id
                                                         order by s2.as_of desc nulls last limit 1)), '[]'::jsonb) end,
    'aging', (select to_jsonb(a) - 'row_hash' - 'id' from public.pb_aging a where a.unit_id = p_unit order by a.as_of desc limit 1),
    'recurring', coalesce((select jsonb_agg(jsonb_build_object('charge', x.charge_name, 'amount', x.amount, 'start', x.start_date, 'end', x.end_date, 'as_of', x.as_of) order by x.as_of desc, x.charge_name)
             from public.pb_recurring_charges x where x.unit_id = p_unit and x.as_of = (select max(as_of) from public.pb_recurring_charges y where y.unit_id = p_unit)), '[]'::jsonb),
    'deposits', coalesce((select jsonb_agg(jsonb_build_object('kind', x.kind, 'amount', x.amount, 'as_of', x.as_of) order by x.kind)
             from public.pb_deposit_detail x where x.unit_id = p_unit and x.as_of = (select max(as_of) from public.pb_deposit_detail y where y.unit_id = p_unit)), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('kind', rr.kind, 'code', r.code, 'as_of', r.as_of, 'resident', rr.resident, 'data', rr.data)
               order by r.as_of desc nulls last, rr.kind)
             from public.pb_report_rows rr join public.pb_reports r on r.id = rr.report_id
             where rr.unit_id = p_unit and r.audience = 'staff'
               and rr.kind in ('move_out_reasons','late_payments','lease_rent_changes','renewals','rent_roll','rent_roll_recurring','lease_listing','expirations','occupancy','vacancy','moves','notices','lease_history','ledger','receipts','deposits','recurring','aging','directory',
                            'lease_expirations','lease_activity','lease_account_status','lease_account_history','delinquents','delinquents_prepaids','aging_items','rent_roll_charges','rent_roll_future','tenant_list','resident_charges','delinquency_by_transaction')), '[]'::jsonb)
  ) into v;
  return v;
end $function$;
