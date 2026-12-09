// POST /functions/v1/submit-maintenance  (verify_jwt = false: public form, protected by Turnstile + rate limit)
// Sends a short staff alert email only when ALERTS_ENABLED=true (see _shared/common.ts). Never emails or texts the tenant.
// Returns one-time signed upload URLs for up to 4 photos; the browser uploads each JPEG straight to private storage.
import { admin, clientIp, corsHeaders, isPreviewRequest, json, looksSensitive, rateLimitOk, sendAlert, sha256Hex, str, verifyTurnstile } from "../_shared/common.ts";

const CATEGORIES = ["plumbing", "electrical", "heating_cooling", "appliance", "doors_locks_windows",
  "pests", "walls_floors_ceilings", "smoke_detector", "washer_dryer", "other"];
const URGENCY = ["routine", "urgent", "emergency"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);

  const raw = await req.text();
  if (raw.length > 10_000) return json(req, { error: "Too large" }, 413);
  let b: Record<string, unknown>;
  try { b = JSON.parse(raw); } catch { return json(req, { error: "Bad request" }, 400); }

  if (b.website) return json(req, { ok: true }); // honeypot

  const ip = clientIp(req);
  if (!(await verifyTurnstile(String(b.turnstile ?? ""), ip))) {
    return json(req, { error: "Please complete the spam check and try again." }, 400);
  }

  const db = admin();
  const ipHash = await sha256Hex(ip + (Deno.env.get("RATE_SALT") ?? ""));
  if (!(await rateLimitOk(db, "maintenance", ipHash, 8))) {
    return json(req, { error: "Too many requests. Please call the office." }, 429);
  }

  const photoCount = Math.max(0, Math.min(4, Number(b.photo_count ?? 0) | 0));

  const row = {
    category: CATEGORIES.includes(String(b.category)) ? String(b.category) : null,
    urgency: URGENCY.includes(String(b.urgency)) ? String(b.urgency) : "routine",
    unit: str(b.unit, 40),
    reporter_name: str(b.reporter_name, 120),
    phone: str(b.phone, 30),
    email: str(b.email, 200),
    description: str(b.description, 2000),
    permission_to_enter: b.permission_to_enter === "call_first" ? "call_first" : "yes",
    pets_in_unit: b.pets_in_unit === true,
    ip_hash: ipHash,
    is_preview: isPreviewRequest(req),
  };
  if (!row.category || !row.unit || !row.reporter_name || !row.phone || !row.description || row.description.length < 5) {
    return json(req, { error: "Please fill in unit, name, phone, problem type and a short description." }, 400);
  }
  if (looksSensitive(JSON.stringify({ ...row, ip_hash: "" }))) {
    return json(req, { error: "Please remove any ID, bank or card numbers. We never ask for them here." }, 400);
  }

  const { data, error } = await db.from("maintenance_requests").insert(row).select("id, ticket_no").single();
  if (error) {
    console.error("maintenance insert failed", error.code, error.message);
    return json(req, { error: "We could not save your request. Please call the office." }, 500);
  }

  const uploads: { path: string; url: string }[] = [];
  const paths: string[] = [];
  for (let i = 0; i < photoCount; i++) {
    const path = `${data.id}/${i + 1}-${crypto.randomUUID().slice(0, 8)}.jpg`;
    const { data: signed, error: sErr } = await db.storage.from("maintenance-photos").createSignedUploadUrl(path);
    if (!sErr && signed) {
      uploads.push({ path, url: signed.signedUrl });
      paths.push(path);
    }
  }
  if (paths.length) await db.from("maintenance_requests").update({ photo_paths: paths }).eq("id", data.id);

  await sendAlert("maintenance", `M-${data.ticket_no}`, `${row.urgency === "routine" ? "New" : row.urgency.toUpperCase()} maintenance request M-${data.ticket_no}`, [
    ["Type", "Maintenance request"],
    ["Reference", `M-${data.ticket_no}`],
    ["Urgency", row.urgency],
    ["Category", row.category],
    ["Unit", row.unit ?? ""],
    ["Name", row.reporter_name ?? ""],
    ["Photos", String(paths.length)],
  ], Deno.env.get("ALERT_TO_MAINTENANCE") ?? "maintenance@stonecreekapartmentsslidell.com", row.is_preview);
  return json(req, { ok: true, reference: `M-${data.ticket_no}`, uploads });
});
