// POST /functions/v1/send-lease   (staff only: admin or manager; verify_jwt = false, checks the login itself)
// Body: { application_id? , resident_id?, unit_id, signer_name?, signer_email, monthly_rent, security_deposit,
//         start_date, end_date, delivery: "email" | "embedded" }
// Builds a SAMPLE lease PDF and creates a SignWell document in TEST MODE ONLY.
//   delivery "email":    SignWell emails the signer the signing link (test mode).
//   delivery "embedded": SignWell sends NO email; staff get a signing link to open or hand over themselves.
// This function sends no email of its own. No SSN or ID numbers are collected or accepted.
import { admin, looksSensitive } from "../_shared/common.ts";
import { createTestDocument, sw, out, cors, requireManager } from "../_shared/signwell.ts";
import { buildSampleLease } from "../_shared/leasepdf.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const b64 = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const amount = (v: unknown, max: number): number | null => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 100) / 100 : null; };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== "POST") return out(req, { error: "Method not allowed" }, 405);
  const db = admin();
  const who = await requireManager(req, db);
  if (who instanceof Response) return who;

  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return out(req, { error: "Bad request" }, 400); }

  const application_id = b.application_id ? String(b.application_id) : null;
  const resident_id = b.resident_id ? String(b.resident_id) : null;
  const unit_id = String(b.unit_id ?? "");
  const email = String(b.signer_email ?? "").trim().toLowerCase();
  const delivery = b.delivery === "embedded" ? "embedded" : "email";
  const rent = amount(b.monthly_rent, 100000), deposit = amount(b.security_deposit, 100000);
  const start = String(b.start_date ?? ""), end = String(b.end_date ?? "");
  if (!UUID.test(unit_id) || (application_id && !UUID.test(application_id)) || (resident_id && !UUID.test(resident_id))) return out(req, { error: "Pick the person and the apartment." }, 400);
  if (!application_id && !resident_id) return out(req, { error: "Pick an approved applicant or a current resident." }, 400);
  if (!EMAIL.test(email) || email.length > 200) return out(req, { error: "Type a valid signer email." }, 400);
  if (rent == null || rent <= 0 || deposit == null) return out(req, { error: "Check the rent and deposit amounts." }, 400);
  if (!DATE.test(start) || !DATE.test(end) || end <= start) return out(req, { error: "Check the start and end dates." }, 400);

  // who is signing
  let signer_name = String(b.signer_name ?? "").trim().slice(0, 120);
  if (application_id) {
    const { data: app } = await db.from("applications").select("id, full_name, status, property_id").eq("id", application_id).maybeSingle();
    if (!app) return out(req, { error: "Application not found." }, 404);
    if (app.status !== "approved") return out(req, { error: "Only an approved application can get a lease." }, 409);
    signer_name = app.full_name;
  } else {
    const { data: res } = await db.from("residents").select("id, full_name").eq("id", resident_id!).maybeSingle();
    if (!res) return out(req, { error: "Resident not found." }, 404);
    signer_name = res.full_name;
  }
  if (signer_name.length < 2) return out(req, { error: "Signer name is missing." }, 400);
  if (looksSensitive(signer_name + " " + email)) return out(req, { error: "Please remove any Social Security, ID, bank or card numbers. We never ask for them." }, 400);

  const { data: unit } = await db.from("units").select("id, building, unit_number, property_id").eq("id", unit_id).maybeSingle();
  if (!unit) return out(req, { error: "Apartment not found." }, 404);
  // "404 Joseph Street, Unit 05"; a whole-building unit (unit number 3+ digits) is just the building address
  const unit_label = (/^\d{3,}$/.test(String(unit.unit_number)) ? String(unit.building) : `${unit.building}, Unit ${unit.unit_number}`).slice(0, 40);
  const { data: prop } = await db.from("properties").select("name, address, city, state, zip, office_phone").eq("id", unit.property_id).maybeSingle();
  const property_line = prop ? [prop.name, [prop.address, prop.city, [prop.state, prop.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ")].filter(Boolean).join(", ") : "Stone Creek Apartments";

  // do not send the same person the same lease twice
  const dupe = db.from("lease_signings").select("id, status").in("status", ["creating", "sent", "viewed"]).eq("signer_email", email).eq("unit_id", unit_id);
  const { data: open } = await dupe.limit(1);
  if (open && open.length) return out(req, { error: "A lease for this person and apartment is already out for signing. Use Check status.", id: open[0].id }, 409);

  const { data: row, error: insErr } = await db.from("lease_signings").insert({
    property_id: unit.property_id, application_id, resident_id, unit_id, unit_label, signer_name, signer_email: email,
    monthly_rent: rent, security_deposit: deposit, start_date: start, end_date: end, delivery, status: "creating", created_by: who.uid,
  }).select("*").single();
  if (insErr || !row) { console.error("signing insert", insErr?.code, insErr?.message); return out(req, { error: "Could not save the lease record." }, 500); }

  const fail = async (msg: string, status = 502) => {
    await db.from("lease_signings").update({ status: "error", error_message: msg.slice(0, 500) }).eq("id", row.id);
    return out(req, { error: msg, id: row.id }, status);
  };

  // sample lease PDF with the signature and date fields placed on page 2
  const lease = await buildSampleLease({
    signer_name, unit_label, monthly_rent: rent, security_deposit: deposit, start_date: start, end_date: end,
    property_line, office_phone: prop?.office_phone || "(985) 781-0149",
  });
  const recipientId = "1";
  const payload: Record<string, unknown> = {
    name: `SAMPLE TEST lease - ${unit_label} - ${signer_name}`.slice(0, 120),
    subject: "TEST: sample lease for signing, Stone Creek Apartments",
    message: "This is a TEST of our online lease signing. It is a sample, not a real lease. Nothing you sign is binding.",
    files: [{ name: "sample-test-lease.pdf", file_base64: b64(lease.bytes) }],
    recipients: [{ id: recipientId, name: signer_name, email }],
    fields: [lease.fields.map((f) => ({ ...f, recipient_id: recipientId, required: true }))],
    draft: false, reminders: false, allow_decline: true, allow_reassign: false, expires_in: 14,
    embedded_signing: delivery === "embedded",
    embedded_signing_notifications: false,
    custom_requester_name: "Stone Creek Apartments",
    metadata: { signing_id: row.id, purpose: "sample-test-lease" },
  };
  const res = await createTestDocument(db, payload);
  if (!res.ok) {
    console.error("signwell create", res.status, JSON.stringify(res.json).slice(0, 300));
    const detail = res.json?.errors ? JSON.stringify(res.json.errors).slice(0, 200) : (res.json?.error ?? res.json?.message ?? "");
    return await fail(`SignWell would not create the document (${res.status}). ${detail}`);
  }
  const doc = res.json;
  const sentAt = new Date().toISOString();
  await db.from("lease_signings").update({ signwell_document_id: doc.id, status: "sent", sent_at: sentAt, last_checked_at: sentAt }).eq("id", row.id);
  await db.from("lease_signing_events").insert({ signing_id: row.id, event_type: "document_created", event_time: sentAt, source: "system", signer_email: email });

  let signing_url: string | null = null;
  if (delivery === "embedded") signing_url = doc.recipients?.[0]?.embedded_signing_url ?? null;
  return out(req, { ok: true, id: row.id, status: "sent", test_mode: true, delivery, signing_url });
});
