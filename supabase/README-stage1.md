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
