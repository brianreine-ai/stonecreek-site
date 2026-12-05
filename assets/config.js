// Stage 1 settings. Nothing here is secret (all of it is visible on the public site).
// Items marked PENDING wait on Brian's answers. Leave "" to hide that part of the page.
window.SC_CONFIG = {
  // Set after the Supabase project exists, e.g. "https://abcd1234.supabase.co/functions/v1"
  FUNCTIONS_URL: "",
  // Cloudflare Turnstile SITE key (public). Cloudflare's always-pass test key for local trials: 1x00000000000000000000AA
  TURNSTILE_SITE_KEY: "0x4AAAAAAGhLOcmxi9gGpiDp",

  OFFICE_PHONE_DISPLAY: "(985) 781-0149",
  OFFICE_PHONE_TEL: "+19857810149",
  OFFICE_HOURS: "Monday–Friday, 9:00 AM–5:00 PM",

  // PENDING: which screening service Brian picks. Full https link, or "" until chosen.
  SCREENING_URL: "",
  SCREENING_NAME: "",            // e.g. "TransUnion SmartMove"
  // PENDING: application fee wording shown on the form. "" hides the fee line.
  APPLICATION_FEE_TEXT: "",      // e.g. "$50 per applicant, paid at the leasing office"
  // PENDING: after-hours emergency number. "" shows office hours only.
  EMERGENCY_PHONE_DISPLAY: "",
  EMERGENCY_PHONE_TEL: ""
};
