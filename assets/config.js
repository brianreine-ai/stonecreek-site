// Stage 1 settings. Nothing here is secret (all of it is visible on the public site).
// Items marked PENDING wait on Brian's answers. Leave "" to hide that part of the page.
window.SC_CONFIG = {
  // Supabase project stone-creek (dqgvhwyqsyzgwojsnhhd), Edge Functions base URL
  FUNCTIONS_URL: "https://dqgvhwyqsyzgwojsnhhd.supabase.co/functions/v1",
  // Supabase publishable (anon) key. Public by design; RLS protects the data.
  SUPABASE_URL: "https://dqgvhwyqsyzgwojsnhhd.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_noWyLi44IZ2LyMYpo92WEg_0figc4Ve",
  // Cloudflare Turnstile SITE key (public). Cloudflare's always-pass test key for local trials: 1x00000000000000000000AA
  TURNSTILE_SITE_KEY: "0x4AAAAAAGhLOcmxi9gGpiDp",

  // Online payments through Stripe Checkout. TEST MODE ONLY until Brian approves going live (needs live keys + a code change in the Edge Functions).
  ONLINE_PAYMENTS: true,

  OFFICE_PHONE_DISPLAY: "(985) 781-0149",
  OFFICE_PHONE_TEL: "+19857810149",
  OFFICE_EMAIL: "rent@stonecreekapartmentsslidell.com",
  OFFICE_HOURS: "Monday–Friday, 9:00 AM–5:00 PM",

  // PENDING: which screening service Brian picks. Full https link, or "" until chosen.
  SCREENING_URL: "",
  SCREENING_NAME: "",            // e.g. "TransUnion SmartMove"
  // PENDING: application fee wording shown on the form. "" hides the fee line.
  APPLICATION_FEE_TEXT: "$50 per applicant, paid online on Stripe's secure page after you submit (see the notice below)",  // stage1/preview wording (online payments on)
  // PENDING (Brian): after-hours emergency number. "" keeps the after-hours line hidden on /maintenance/
  // (the page then shows "call the office during office hours"). Example: "(985) 555-0123" and "+19855550123".
  EMERGENCY_PHONE_DISPLAY: "",
  EMERGENCY_PHONE_TEL: ""
};
