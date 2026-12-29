-- Migration 86 (prepared Dec 29, 2026). NOT APPLIED.
-- Preview and live share Supabase project dqgvhwyqsyzgwojsnhhd.
-- Do not apply until Brian approves a production data correction.
--
-- Corrects the Dec 29, 2026 $1 owner test payment link
-- 4859d34f-9a17-4247-b231-231385234c2e (unit 400-01).
-- The staff picker showed primary resident LaCoste, Camry M, but the saved
-- payer was co-tenant Auguillard, Patty because create-checkout ordered
-- lease_residents by role, and "co_tenant" sorts before "primary".
--
-- The refund is already recorded: status = refunded, amount_refunded_cents = 100,
-- refunded_at = 2026-12-29 08:38:27 CT. This statement does not change refund fields.

update public.stripe_payments
   set payer_name = 'LaCoste, Camry M',
       resident_id = '8983969a-3b16-4c89-b8ad-b7ac23a68323',
       updated_at = now()
 where id = '4859d34f-9a17-4247-b231-231385234c2e'
   and lease_id = '719dc133-6b9d-4a74-85bb-1ad84b120a9b'
   and resident_id = 'a53ab8a8-4b5c-4c18-a2a7-3acf5efabb1c'
   and payer_name = 'Auguillard, Patty'
   and status = 'refunded'
   and amount_cents = 100
   and amount_refunded_cents = 100
   and stripe_payment_intent_id = 'pi_3Us1TCGVbNSNlnOO3VDCOyyB';
