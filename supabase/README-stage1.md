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

Not in this branch: staff review screen (Stage 1 still needs one for Brandie), email alerts are coded but OFF (ALERTS_ENABLED secret unset; needs SMTP creds), screening vendor link, fee collection.
