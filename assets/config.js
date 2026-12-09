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
  // Fees shown at the top of /apply/. "" hides a line. Both are due when you apply (Brian, Dec 9, 2026).
  // stage1: both are paid together online (Stripe Checkout, two line items) after you submit. Amounts come from charge_types.
  APPLICATION_FEE_TEXT: "$50 per applicant, due when you apply",
  ADMIN_FEE_TEXT: "$25 per applicant, due when you apply",
  FEES_NOTE: "You pay both online on Stripe's secure page right after you submit this form (see the notice below).",
  // After-hours emergency line on /maintenance/ (Brian, Dec 9, 2026: office line, answered by the answering service).
  // To switch services, change these three. {phone} becomes the tap-to-call link. "" for EMERGENCY_PHONE_DISPLAY hides the line.
  EMERGENCY_PHONE_DISPLAY: "(985) 781-0149",
  EMERGENCY_PHONE_TEL: "+19857810149",
  EMERGENCY_TEXT: "Emergency after hours? Call {phone}, and our answering service will take your call.",
  // Second line under the after-hours line. {911} becomes a tel:911 link. "" hides it.
  EMERGENCY_TEXT_2: "If anyone is in immediate danger, call {911}."
};
