-- Office holidays: no online showings on these days. They live in public.tour_blackouts (day + reason),
-- which tour_open_slots() already skips. To change the list, edit the VALUES below and re-run this file,
-- or add/delete rows in tour_blackouts (admin staff). Weekend dates are listed only for completeness.
-- Dates marked (observed) are assumptions for when a holiday falls on a weekend; remove them if the office is open.
insert into public.tour_blackouts(property_id, day, reason)
select p.id, h.day::date, h.reason
from public.properties p
cross join (values
  ('2026-12-24', 'Office holiday: Christmas Eve'),
  ('2026-12-25', 'Office holiday: Christmas Day'),
  ('2027-01-01', 'Office holiday: New Year''s Day'),
  ('2027-02-09', 'Office holiday: Mardi Gras'),
  ('2027-03-26', 'Office holiday: Good Friday'),
  ('2027-05-31', 'Office holiday: Memorial Day'),
  ('2027-07-04', 'Office holiday: Independence Day'),
  ('2027-07-05', 'Office holiday: Independence Day (observed)'),
  ('2027-09-06', 'Office holiday: Labor Day'),
  ('2027-11-25', 'Office holiday: Thanksgiving'),
  ('2027-12-24', 'Office holiday: Christmas Eve'),
  ('2027-12-25', 'Office holiday: Christmas Day'),
  ('2027-12-31', 'Office holiday: New Year''s Day (observed)'),
  ('2028-01-01', 'Office holiday: New Year''s Day')
) as h(day, reason)
where p.code = 'stone-creek'
on conflict (property_id, day) do update set reason = excluded.reason;
