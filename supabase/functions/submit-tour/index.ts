// POST /functions/v1/submit-tour  (verify_jwt = false: public "Book a showing" form)
// Inserts the showing request into tour_requests. The database trigger tour_requests_guard still checks
// the slot, blocks double-booking, holidays (tour_blackouts), SSN/card-like text and abuse limits.
// Turnstile spam check (same key/secret as applications). Then emails a short alert to rent@ AND brian@ when ALERTS_ENABLED=true; every send is written to alert_log.
// Never emails or texts the person who booked.
import { admin, BRIAN_ALERT_COPY, clientIp, corsHeaders, isPreviewRequest, json, looksSensitive, sendAlert, str, verifyTurnstile } from "../_shared/common.ts";

const PLANS = ["Evangeline", "Feliciana", "Vermillion", "Acadianne", "Any 1 bedroom", "Not sure"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);

  // deno-lint-ignore no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return json(req, { error: "Bad request" }, 400); }
  if (b?.website) return json(req, { ok: true }); // bot trap

  if (!(await verifyTurnstile(String(b.turnstile ?? ""), clientIp(req)))) {
    return json(req, { error: "Please complete the spam check and try again." }, 400);
  }

  const plan = str(b.floor_plan, 40) ?? "Not sure";
  const slot = str(b.slot_start, 40);
  const row = {
    floor_plan: PLANS.includes(plan) ? plan : "Not sure",
    slot_start: slot,
    full_name: str(b.full_name, 100),
    phone: str(b.phone, 30),
    email: str(b.email, 200),
    notes: str(b.notes, 1000),
    is_preview: isPreviewRequest(req),
  };
  if (!row.slot_start || isNaN(Date.parse(row.slot_start))) return json(req, { error: "Please pick a day and a time.", code: "22023" }, 400);
  if (!row.full_name || !row.phone) return json(req, { error: "Please enter your name and phone number.", code: "22023" }, 400);
  if (looksSensitive(`${row.full_name} ${row.notes ?? ""}`)) {
    return json(req, { error: "Please do not include Social Security or card numbers.", code: "22023" }, 400);
  }

  const db = admin();
  const { data, error } = await db.from("tour_requests").insert(row).select("ref, slot_start, floor_plan").single();
  if (error) {
    if (error.code === "23505") return json(req, { error: "That time is no longer open. Please pick another.", code: "23505" }, 409);
    if (error.code === "22023") return json(req, { error: error.message, code: "22023" }, 400);
    console.error("tour insert failed", error.code, error.message);
    return json(req, { error: "Something went wrong. Please call the office." }, 500);
  }

  const when = new Date(data.slot_start).toLocaleString("en-US", {
    timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }) + " Central";
  await sendAlert("tour", data.ref, `New showing request ${data.ref}: ${when}`, [
    ["Type", "Showing (tour) request"],
    ["Reference", data.ref],
    ["Showing time", when],
    ["Floor plan", data.floor_plan],
    ["Name", row.full_name ?? ""],
    ["Phone", row.phone ?? ""],
    ["Email", row.email ?? "(none)"],
    ["Note", row.notes ? "yes, see staff Showings screen" : "none"],
  ], [Deno.env.get("ALERT_TO_TOURS") ?? Deno.env.get("ALERT_TO") ?? "rent@stonecreekapartmentsslidell.com", BRIAN_ALERT_COPY], row.is_preview);
  return json(req, { ok: true, reference: data.ref });
});
