-- Brian, Dec 8, 2026 10:49 AM CT: "Dogs 500 cats 300." Default amounts only (global rows).
-- charges store their own amount, so posted charges are not affected (0 pet charges existed when applied).
update public.charge_types set default_amount = 500.00 where code = 'PET_DOG' and property_id is null;
update public.charge_types set default_amount = 300.00 where code = 'PET_CAT' and property_id is null;
