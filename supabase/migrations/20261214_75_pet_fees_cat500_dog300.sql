-- PREPARED, NOT APPLIED (Dec 14, 2026). charge_types is shared by the live site and the preview.
-- Brandie (manager), 3:48 PM Dec 14, relayed by Chief: cats $500, dogs $300.
-- This reverses migration 12 (Brian, Dec 8: "Dogs 500 cats 300"). Apply only after Brian confirms.
update public.charge_types set default_amount = 300.00, updated_at = now() where code = 'PET_DOG' and property_id is null;
update public.charge_types set default_amount = 500.00, updated_at = now() where code = 'PET_CAT' and property_id is null;
