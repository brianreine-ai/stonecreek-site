// POST /functions/v1/submit-application  (verify_jwt = false: public form, protected by Turnstile + rate limit)
// Sends a short staff alert email only when ALERTS_ENABLED=true (see _shared/common.ts). Never emails or texts the applicant.
import { admin, BRIAN_ALERT_COPY, clientIp, corsHeaders, isPreviewRequest, json, looksSensitive, num, rateLimitOk, sendAlert, sha256Hex, str, verifyTurnstile } from "../_shared/common.ts";

const CONSENT_VERSION = "2026-12-draft-1";
const UNITS = ["Evangeline", "Feliciana", "Vermillion", "Acadianne", "No preference"];

function list(v: unknown, max: number, fields: Record<string, number>): Record<string, string>[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, max).map((row) => {
    const out: Record<string, string> = {};
    for (const [k, len] of Object.entries(fields)) {
      const s = str((row as Record<string, unknown>)?.[k], len);
      if (s) out[k] = s;
    }
    return out;
  }).filter((r) => Object.keys(r).length > 0);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);

  const raw = await req.text();
  if (raw.length > 30_000) return json(req, { error: "Too large" }, 413);
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw); } catch { return json(req, { error: "Bad request" }, 400); }

  if (b.website) return json(req, { ok: true }); // honeypot: pretend success

  const ip = clientIp(req);
  if (!(await verifyTurnstile(String(b.turnstile ?? ""), ip))) {
    return json(req, { error: "Please complete the spam check and try again." }, 400);
  }

  const db = admin();
  const ipHash = await sha256Hex(ip + (Deno.env.get("RATE_SALT") ?? ""));
  if (!(await rateLimitOk(db, "application", ipHash, 5))) {
    return json(req, { error: "Too many submissions. Please call the office." }, 429);
  }

  if (b.consent !== true) return json(req, { error: "Please check the consent box." }, 400);

  const row = {
    unit_type_pref: UNITS.includes(String(b.unit_type_pref)) ? String(b.unit_type_pref) : null,
    move_in_date: /^\d{4}-\d{2}-\d{2}$/.test(String(b.move_in_date ?? "")) ? String(b.move_in_date) : null,
    full_name: str(b.full_name, 120),
    email: str(b.email, 200),
    phone: str(b.phone, 30),
    current_address: str(b.current_address, 300),
    current_rent: num(b.current_rent, 100000),
    move_in_current: str(b.move_in_current, 40),
    current_landlord: str(b.current_landlord, 120),
    landlord_phone: str(b.landlord_phone, 30),
    reason_leaving: str(b.reason_leaving, 500),
    employer: str(b.employer, 120),
    job_title: str(b.job_title, 120),
    employer_phone: str(b.employer_phone, 30),
    employed_since: str(b.employed_since, 40),
    monthly_income: num(b.monthly_income, 1000000),
    other_income: num(b.other_income, 1000000),
    other_income_src: str(b.other_income_src, 200),
    occupants: list(b.occupants, 8, { name: 120, relationship: 60, age: 10 }),
    pets: list(b.pets, 4, { kind: 40, breed: 80, weight_lbs: 10, name: 60 }),
    vehicles: list(b.vehicles, 4, { year: 6, make: 40, model: 40, color: 30, plate: 20 }),
    refs: list(b.refs, 3, { name: 120, phone: 30, relationship: 60 }),
    comments: str(b.comments, 1500),
    consent_at: new Date().toISOString(),
    consent_version: CONSENT_VERSION,
    ip_hash: ipHash,
    is_preview: isPreviewRequest(req),
  };

  if (!row.full_name || !row.email || !row.phone || !row.current_address) {
    return json(req, { error: "Please fill in name, email, phone and current address." }, 400);
  }
  if (looksSensitive(JSON.stringify({ ...row, ip_hash: "", is_preview: false }))) {
    return json(req, { error: "Please remove any Social Security, ID, bank or card numbers. We never ask for them here." }, 400);
  }

  const { data, error } = await db.from("applications").insert(row).select("application_no").single();
  if (error) {
    console.error("application insert failed", error.code, error.message);
    return json(req, { error: "We could not save your application. Please call the office." }, 500);
  }
  await sendAlert("application", `A-${data.application_no}`, `New application A-${data.application_no}`, [
    ["Type", "Rental application"],
    ["Reference", `A-${data.application_no}`],
    ["Applicant", row.full_name ?? ""],
    ["Unit type wanted", row.unit_type_pref ?? "not given"],
  ], [Deno.env.get("ALERT_TO") ?? "rent@stonecreekapartmentsslidell.com", BRIAN_ALERT_COPY], row.is_preview);
  return json(req, { ok: true, reference: `A-${data.application_no}` });
});
