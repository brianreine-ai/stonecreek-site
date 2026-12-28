-- $25 administrative fee, due when you apply (Brian, Dec 9, 2026). Paid online with the $50 application fee
-- as a second line item in the same Stripe Checkout (stage1 / test mode). needs_confirmation stays true until
-- the office confirms whether it is per applicant or per apartment.
insert into public.charge_types (property_id, code, name, kind, default_amount, recurring, refundable, taxable, source, needs_confirmation, active, notes)
select null, 'ADMIN_FEE', 'Administrative fee', 'fee', 25.00, false, false, false, 'Apartments.com listing; Brian Dec 9 2026', true, true,
       'Due when you apply (Brian, Dec 9, 2026). Charged with the application fee at online checkout. Per applicant vs per apartment unconfirmed.'
where not exists (select 1 from public.charge_types where code = 'ADMIN_FEE' and property_id is null);

-- Public read of just the two apply-time fees (cents). Same shape as before plus admin_cents.
create or replace function public.public_app_fee()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'cents', round(t.default_amount * 100)::int,
    'confirmed', not t.needs_confirmation,
    'admin_cents', coalesce((select round(a.default_amount * 100)::int from public.charge_types a
                             where a.code = 'ADMIN_FEE' and a.property_id is null and a.active and a.default_amount > 0 limit 1), 0))
  from public.charge_types t where t.code = 'APP_FEE' and t.property_id is null and t.active and t.default_amount > 0 limit 1
$$;
revoke execute on function public.public_app_fee() from public;
grant execute on function public.public_app_fee() to anon, authenticated;
