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

  OFFICE_PHONE_DISPLAY: "(985) 781-0149",
  OFFICE_PHONE_TEL: "+19857810149",
  OFFICE_EMAIL: "rent@stonecreekapartmentsslidell.com",
  OFFICE_HOURS: "Monday–Friday, 9:00 AM–5:00 PM",

  // PENDING: which screening service Brian picks. Full https link, or "" until chosen.
  SCREENING_URL: "",
  SCREENING_NAME: "",            // e.g. "TransUnion SmartMove"
  // PENDING: application fee wording shown on the form. "" hides the fee line.
  // Fees shown at the top of /apply/. "" hides a line. When each is due is not in any source yet, so the office explains it.
  APPLICATION_FEE_TEXT: "$50 per applicant. The office will tell you how and when to pay it",
  ADMIN_FEE_TEXT: "$25. The office will explain when it's due",
  // After-hours emergency line on /maintenance/ (Brian, Dec 9, 2026: office line, answered by the answering service).
  // To switch services, change these three. {phone} becomes the tap-to-call link. "" for EMERGENCY_PHONE_DISPLAY hides the line.
  EMERGENCY_PHONE_DISPLAY: "(985) 781-0149",
  EMERGENCY_PHONE_TEL: "+19857810149",
  EMERGENCY_TEXT: "Emergency after hours? Call {phone}, and our answering service will take your call."
};
