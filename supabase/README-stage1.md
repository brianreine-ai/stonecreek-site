# Stage 1 build notes (branch `stage1`; backend live on Supabase project stone-creek, not published to main)

Files
- `stage1_schema.sql`  tables, guards, RLS, private photo bucket. Tested locally on an empty Postgres (PGlite) with stubbed auth/storage.
- `functions/_shared/common.ts`, `functions/submit-application/`, `functions/submit-maintenance/`  Edge Functions (public, `verify_jwt = false`).
- `../apply/index.html`, `../maintenance/index.html`, `../assets/forms.css|forms.js|config.js`  the two public pages.

Go-live checklist (each step needs Brian's OK where marked)
1. Brian upgrades the Supabase org to Pro in the dashboard (billing). [OK needed]
2. Create a NEW project for Stone Creek in that org (do not reuse "Project Onni"). [cost OK needed]
3. Apply `stage1_schema.sql`.
4. Create Cloudflare Turnstile widget (free). Put the SITE key in `assets/config.js`. [account OK needed]
5. Set secrets: `TURNSTILE_SECRET`, `RATE_SALT`. Deploy both functions with JWT verification off.
6. Set `FUNCTIONS_URL` in `assets/config.js`; fill the PENDING items (screening link, fee text, emergency phone).
7. Add staff: create Auth users, then insert rows into `staff_roles`.
8. Test end to end with Turnstile test keys, then real keys. Confirm a real photo upload works (signed-upload request shape is unverified).
9. Merge `stage1` to `main` only after Brian approves the look. [publish OK needed]

Staff screen: `../staff/index.html`, `../assets/staff.js|staff.css`, vendored `../assets/vendor/supabase-js-2.120.0.umd.js` (pinned, sha256 41d8bb73...1e474). Email + password sign-in; no signups. Add a person: create the Auth user in Supabase (Auth > Users, signups OFF), then `insert into public.staff_roles (user_id, role, display_name) values ('<uuid>','manager','Brandie');`. Roles: admin and manager see applications + repairs; maintenance sees repairs only.

Not in this branch: email alerts are coded but OFF (ALERTS_ENABLED secret unset; needs SMTP creds), screening vendor link, fee collection.

Stage 2a (rent roll): `stage2_rentroll.sql` adds units, residents, leases, lease_residents, data_sources and the `rent_roll` view (staff read only: admin, manager, finance; no anon access). Staff page: `../staff/rent-roll/` (`../assets/rentroll.js|css`). The resident data itself is loaded straight into Supabase and is never kept in this repo. Loaded Dec 5, 2026 from Brandie's PropertyBoss Rent Roll A410 (as of 11/19/2026) and Current Lease Listing A158 (11/18/2026), Stone Creek only.

Stage 3e (Dec 8, 2026): lease e-signing with SignWell, TEST MODE ONLY (migration `migrations/20261208_13_lease_signing.sql`)
- Staff page `../staff/leases/` (`../assets/leases.js`): pick an approved applicant (or a current resident for a renewal), apartment, rent, deposit, dates, and how the signer gets it. Admin/manager only.
- Edge Functions (all `verify_jwt = false`, each checks its own auth): `send-lease` (staff: builds a SAMPLE lease PDF with pdf-lib and creates the SignWell document with test_mode true), `lease-signing` (staff: refresh status / get embedded signing link / signed-PDF download link / cancel), `signwell-webhook` (SignWell: hash-verified events -> status, then the signed PDF is downloaded and kept in the private `lease-docs` bucket under `signed-leases/`).
- Tables: `lease_signings` (one row per lease sent; `test_mode` is locked to true by a CHECK) and `lease_signing_events` (event log, duplicate-safe). Staff read only; Edge Functions write.
- Secrets live in Supabase Vault (`signwell_api_key`, `signwell_webhook_id`), read by Edge Functions through `get_integration_secret()` (service role only). Nothing secret is in this repo or in the browser. The webhook is registered in the SignWell account to `.../functions/v1/signwell-webhook`.
- Sample lease only: placeholder wording, red "SAMPLE / TEST" banner. Real Louisiana lease wording, a landlord countersignature and any SignWell template still need Brian's decision. Going live = a deliberate code change (TEST_MODE in `_shared/signwell.ts` + the CHECK) and Brian's approval; the free API allows 25 live documents a month.
- Deploy note: the Supabase connector deploys each function with its files under `source/` plus `_shared/` (see the deploy calls in the Dec 8 log).

Stage 3f (payments, Stripe TEST MODE ONLY): `migrations/20261208_20_stripe_payments.sql`, Edge Functions `create-checkout` and `stripe-webhook` (both `verify_jwt = false`; they check the caller / the Stripe signature themselves), `functions/_shared/stripe.ts`.
- Pages: `../pay/` (result page + "pay my application fee later"), apply page (La. R.S. 9:3258.1 notice + Pay button), tenant portal "Pay rent online", staff `../staff/payments/` (payment links + list + CSV).
- Secrets live in Supabase Vault, not in this repo: `stripe_secret_key`, `stripe_webhook_secret` (read only by the service role through `get_stripe_secret()`). The code refuses any key that is not `sk_test_...` (`TEST_ONLY` in `_shared/stripe.ts`).
- Test webhook endpoint (Stripe test mode): `we_1UkbEqGVbNSNlnOOFKKMZ1MV` -> `/functions/v1/stripe-webhook`. Events: checkout.session.completed / async_payment_succeeded / async_payment_failed / expired, charge.refunded.
- Table `stripe_payments` (all Stripe attempts; RLS: staff read all, a tenant reads their own), `stripe_events` (dedupe), view `stripe_payments_export` (QuickBooks-ready; QuickBooks stays read-only). The ledger table `payments` is NOT written yet (waits for the Stage 3 cut-over).
- Application fee amount = charge_types APP_FEE (PLACEHOLDER $50, needs Brian's confirmation). Shown on the apply page from `public_app_fee()`.
- Going live (needs Brian's OK): live keys into Vault, new live webhook endpoint + secret, flip `TEST_ONLY`, confirm fee amounts, attorney review of the fee notice, decide who pays processing fees.
